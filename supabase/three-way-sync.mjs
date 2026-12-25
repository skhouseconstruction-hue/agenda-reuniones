/**
 * Explicit, opt-in three-way synchronization coordinator.
 *
 * This module is intentionally NOT wired into the automatic runner or UI.
 * The caller must provide backup and local mutation adapters that preserve
 * each module's native storage semantics. No baseline is advanced until both
 * sides have been read back and compared.
 */
import { planThreeWayReconciliation } from './reconciliation.mjs';

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ':' + canonicalJson(value[key])
    ).join(',') + '}';
  }
  return JSON.stringify(value);
}
function dataOf(row) {
  if (row && Object.prototype.hasOwnProperty.call(row, 'data')) return row.data;
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  const { id: _identity, ...payload } = row;
  return payload;
}
function normalizeLocal(records, moduleKey) {
  if (!Array.isArray(records)) throw new TypeError(moduleKey + ' local records must be an array.');
  const seen = new Set();
  return records.map((row) => {
    if (!row || row.id === undefined || row.id === null || !String(row.id).trim()) {
      throw new TypeError(moduleKey + ' contains a local record without an id.');
    }
    const id = String(row.id);
    if (seen.has(id)) throw new TypeError(moduleKey + ' contains duplicate local id: ' + id);
    seen.add(id);
    return { ...row, id };
  });
}
function normalizeCloud(records, moduleKey) {
  if (!Array.isArray(records)) throw new TypeError(moduleKey + ' cloud records must be an array.');
  return records.map((row) => {
    if (!row || !row.record_key || !Number.isSafeInteger(row.version) || row.version < 1) {
      throw new TypeError(moduleKey + ' contains an invalid cloud record or version.');
    }
    return { ...row, record_key: String(row.record_key), data: dataOf(row.data) };
  });
}
function snapshot(local, cloud) {
  const cloudById = new Map(cloud.map((row) => [String(row.record_key), row]));
  const localById = new Map(local.map((row) => [String(row.id), row]));
  if (localById.size !== cloudById.size) throw new Error('Local and cloud snapshots have different record counts.');
  const records = [];
  for (const [id, row] of localById) {
    const remote = cloudById.get(id);
    if (!remote || canonicalJson(dataOf(row)) !== canonicalJson(dataOf(remote.data))) {
      throw new Error('Local/cloud read-back mismatch for record ' + id + '.');
    }
    records.push({ id, data: dataOf(row), version: remote.version });
  }
  return records;
}

export function createThreeWaySync({
  adapter, moduleKeys, baselineStore, organizationId,
  readLocal, writeLocalRecord, removeLocalRecord, backupLocal,
  tombstonesEnabled = false,
  allowDeletes = false
}) {
  if (!adapter || typeof adapter.pullModule !== 'function' ||
      typeof adapter.pullTombstones !== 'function' ||
      typeof adapter.createRecord !== 'function' ||
      typeof adapter.updateRecord !== 'function' ||
      typeof adapter.removeRecord !== 'function') {
    throw new TypeError('A tombstone-capable sync adapter is required.');
  }
  if (!tombstonesEnabled) throw new Error('Three-way sync is disabled until the tombstone migration is confirmed.');
  if (!baselineStore || typeof baselineStore.load !== 'function' ||
      typeof baselineStore.commitVerifiedSnapshot !== 'function') {
    throw new TypeError('A persistent baseline store is required.');
  }
  if (!Array.isArray(moduleKeys) || !moduleKeys.length ||
      moduleKeys.some((key) => typeof key !== 'string' || !key.trim())) {
    throw new TypeError('At least one module key is required.');
  }
  if (typeof readLocal !== 'function' || typeof writeLocalRecord !== 'function' ||
      typeof removeLocalRecord !== 'function' || typeof backupLocal !== 'function') {
    throw new TypeError('Read, write, remove, and backup local adapters are required.');
  }
  if (typeof organizationId !== 'string' || !organizationId.trim()) {
    throw new TypeError('A valid organizationId is required.');
  }
  const keys = [...new Set(moduleKeys.map((key) => key.trim()))];
  let busy = false;

  async function readState(moduleKey) {
    const [baseline, localRaw, cloudRaw, tombstoneRaw] = await Promise.all([
      baselineStore.load(organizationId, moduleKey),
      readLocal(moduleKey),
      adapter.pullModule(moduleKey, { limit: 1000 }),
      adapter.pullTombstones(moduleKey, { limit: 1000 })
    ]);
    const local = normalizeLocal(localRaw, moduleKey);
    const cloud = normalizeCloud(cloudRaw || [], moduleKey);
    const tombstones = tombstoneRaw || [];
    return {
      baseline: baseline?.records || [],
      baselineRevision: baseline?.revision || 0,
      local, cloud, tombstones
    };
  }

  async function initializeBaseline() {
    if (busy) throw new Error('A three-way synchronization is already running.');
    busy = true;
    try {
      const results = [];
      for (const moduleKey of keys) {
        const state = await readState(moduleKey);
        if (state.baselineRevision !== 0 || state.baseline.length) {
          throw new Error(moduleKey + ': ya existe una referencia inicial; no se reemplazará.');
        }
        if (state.tombstones.length) {
          throw new Error(moduleKey + ': hay eliminaciones registradas en la nube; no se puede establecer una referencia inicial automáticamente.');
        }
        const records = snapshot(state.local, state.cloud);
        const [localCheckRaw, cloudCheckRaw, tombstoneCheck] = await Promise.all([
          readLocal(moduleKey),
          adapter.pullModule(moduleKey, { limit: 1000 }),
          adapter.pullTombstones(moduleKey, { limit: 1000 })
        ]);
        if ((tombstoneCheck || []).length) {
          throw new Error(moduleKey + ': apareció una eliminación durante la verificación.');
        }
        const verifiedRecords = snapshot(
          normalizeLocal(localCheckRaw, moduleKey),
          normalizeCloud(cloudCheckRaw || [], moduleKey)
        );
        if (canonicalJson(records) !== canonicalJson(verifiedRecords)) {
          throw new Error(moduleKey + ': los datos cambiaron durante la verificación; vuelve a revisar.');
        }
        const saved = await baselineStore.commitVerifiedSnapshot({
          organizationId, moduleKey, records: verifiedRecords,
          expectedRevision: 0,
          verification: { verified: true, remoteReadBack: true, localReadBack: true }
        });
        results.push({ moduleKey, baselineRevision: saved.revision, records: saved.records.length });
      }
      return { initialized: true, modules: results };
    } finally {
      busy = false;
    }
  }

  // Establish a device baseline from a stable cloud snapshot while preserving
  // intentional local edits as pending changes. This is opt-in and must only
  // be used when the cloud is the explicitly trusted starting point.
  async function initializeBaselineFromCloud() {
    if (busy) throw new Error('A three-way synchronization is already running.');
    busy = true;
    try {
      const results = [];
      for (const moduleKey of keys) {
        const state = await readState(moduleKey);
        if (state.baselineRevision !== 0 || state.baseline.length) {
          throw new Error(moduleKey + ': ya existe una referencia inicial; no se reemplazará.');
        }
        if (state.tombstones.length) {
          throw new Error(moduleKey + ': hay eliminaciones registradas en la nube; no se puede establecer una referencia inicial automáticamente.');
        }
        const cloudRecords = state.cloud.map((row) => ({
          id: String(row.record_key), data: dataOf(row.data), version: row.version
        }));
        const [localCheckRaw, cloudCheckRaw, tombstoneCheck] = await Promise.all([
          readLocal(moduleKey),
          adapter.pullModule(moduleKey, { limit: 1000 }),
          adapter.pullTombstones(moduleKey, { limit: 1000 })
        ]);
        if ((tombstoneCheck || []).length) {
          throw new Error(moduleKey + ': apareció una eliminación durante la verificación.');
        }
        const localBefore = canonicalJson(state.local);
        const localAfter = canonicalJson(normalizeLocal(localCheckRaw, moduleKey));
        const cloudAfter = normalizeCloud(cloudCheckRaw || [], moduleKey).map((row) => ({
          id: String(row.record_key), data: dataOf(row.data), version: row.version
        }));
        if (localBefore !== localAfter || canonicalJson(cloudRecords) !== canonicalJson(cloudAfter)) {
          throw new Error(moduleKey + ': los datos cambiaron durante la verificación; vuelve a revisar.');
        }
        const saved = await baselineStore.commitVerifiedSnapshot({
          organizationId, moduleKey, records: cloudRecords,
          expectedRevision: 0,
          verification: { verified: true, remoteReadBack: true, localReadBack: true }
        });
        results.push({ moduleKey, baselineRevision: saved.revision, records: saved.records.length });
      }
      return { initialized: true, source: 'cloud', modules: results };
    } finally {
      busy = false;
    }
  }

  async function preview() {
    const modules = [];
    for (const moduleKey of keys) {
      const state = await readState(moduleKey);
      const plan = planThreeWayReconciliation(state);
      modules.push({ moduleKey, baselineRevision: state.baselineRevision, plan });
    }
    return {
      modules,
      safeToApply: modules.every((item) => item.plan.safeToApply),
      counts: modules.reduce((all, item) => {
        for (const [key, value] of Object.entries(item.plan.counts)) all[key] = (all[key] || 0) + value;
        return all;
      }, {})
    };
  }

  async function reconcile() {
    if (busy) throw new Error('A three-way synchronization is already running.');
    busy = true;
    try {
      const report = await preview();
      if (!report.safeToApply) {
        throw new Error('Reconciliation stopped: conflicts require manual review; no changes were applied.');
      }
      const results = [];
      for (const item of report.modules) {
        const moduleKey = item.moduleKey;
        // Re-read before acting so a stale preview cannot authorize writes.
        const state = await readState(moduleKey);
        const freshPlan = planThreeWayReconciliation(state);
        if (!freshPlan.safeToApply) throw new Error(moduleKey + ': conflicts appeared before apply.');
        if (state.baselineRevision !== item.baselineRevision) {
          throw new Error(moduleKey + ': baseline changed; preview again before applying.');
        }
        const actions = freshPlan.actions;
        if (!allowDeletes && (actions.deleteCloud.length || actions.deleteLocal.length)) {
          throw new Error(moduleKey + ': deletion sync is blocked until attachment cleanup and recovery are integrated. No deletion was applied.');
        }
        const localMutations = actions.createLocal.length + actions.updateLocal.length + actions.deleteLocal.length;
        if (localMutations) await backupLocal(moduleKey);

        for (const action of actions.createCloud) {
          await adapter.createRecord(moduleKey, action.id, action.data);
        }
        for (const action of actions.updateCloud) {
          const updated = await adapter.updateRecord(moduleKey, action.id, action.data, action.expectedVersion);
          if (!updated) throw new Error(moduleKey + '/' + action.id + ': cloud version changed; update aborted.');
        }
        for (const action of actions.deleteCloud) {
          const deleted = await adapter.removeRecord(moduleKey, action.id, action.expectedVersion);
          if (!deleted) throw new Error(moduleKey + '/' + action.id + ': cloud version changed; deletion aborted.');
        }

        // Local callbacks are record-scoped to avoid replacing module arrays or
        // disturbing event order and module-specific storage structures.
        for (const action of actions.createLocal) {
          const record = action.data && typeof action.data === 'object' && !Array.isArray(action.data)
            ? { ...action.data, id: action.id } : { id: action.id, value: action.data };
          await writeLocalRecord(moduleKey, action.id, record, { mode: 'create' });
        }
        for (const action of actions.updateLocal) {
          const record = action.data && typeof action.data === 'object' && !Array.isArray(action.data)
            ? { ...action.data, id: action.id } : { id: action.id, value: action.data };
          await writeLocalRecord(moduleKey, action.id, record, { mode: 'update', expectedBaseline: action.expectedBaseline });
        }
        for (const action of actions.deleteLocal) {
          await removeLocalRecord(moduleKey, action.id, { expectedBaseline: action.expectedBaseline });
        }

        const [localAfterRaw, cloudAfterRaw, tombstonesAfter] = await Promise.all([
          readLocal(moduleKey),
          adapter.pullModule(moduleKey, { limit: 1000 }),
          adapter.pullTombstones(moduleKey, { limit: 1000 })
        ]);
        const localAfter = normalizeLocal(localAfterRaw, moduleKey);
        const cloudAfter = normalizeCloud(cloudAfterRaw || [], moduleKey);
        const tombstoneIds = new Set((tombstonesAfter || []).map((row) => String(row.record_key ?? row.id)));
        for (const id of tombstoneIds) {
          if (localAfter.some((row) => String(row.id) === id)) {
            throw new Error(moduleKey + ': local deletion read-back failed for ' + id + '.');
          }
        }
        const records = snapshot(localAfter, cloudAfter);
        const saved = await baselineStore.commitVerifiedSnapshot({
          organizationId, moduleKey, records,
          expectedRevision: state.baselineRevision,
          verification: { verified: true, remoteReadBack: true, localReadBack: true }
        });
        results.push({ moduleKey, baselineRevision: saved.revision, records: records.length });
      }
      return { applied: true, modules: results };
    } finally {
      busy = false;
    }
  }

  return Object.freeze({ preview, initializeBaseline, initializeBaselineFromCloud, reconcile, get busy() { return busy; } });
}
