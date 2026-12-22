/**
 * Three-way reconciliation planner for device-local and cloud records.
 *
 * This module is deliberately pure: it never writes to local storage or the
 * cloud. Callers must persist the returned baseline only after every planned
 * operation has been verified. Concurrent notes-only edits may be merged conservatively; all other conflicts remain blocked.
 */
function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ':' + canonicalJson(value[key])
    ).join(',') + '}';
  }
  return JSON.stringify(value);
}

function indexRows(rows, label) {
  if (!Array.isArray(rows)) throw new TypeError(label + ' must be an array.');
  const map = new Map();
  for (const row of rows) {
    if (!row || row.id === undefined || row.id === null || !String(row.id).trim()) {
      throw new TypeError(label + ' contains a record without a valid id.');
    }
    const id = String(row.id);
    if (map.has(id)) throw new TypeError(label + ' contains duplicate id: ' + id);
    map.set(id, row);
  }
  return map;
}

function dataOf(row) {
  if (row && Object.prototype.hasOwnProperty.call(row, 'data')) return row.data;
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  const { id: _identity, ...payload } = row;
  return payload;
}
function sameData(left, right) {
  return canonicalJson(dataOf(left)) === canonicalJson(dataOf(right));
}
function isDeleted(row) {
  return Boolean(row && (row.deleted_at || row.deleted === true));
}

// Conservative automatic merge: only the notes field may differ on both
// sides. Every other field must still match the common baseline. Distinct
// non-empty note entries are retained in deterministic cloud-then-local order.
function mergeConcurrentNotes(base, local, cloud) {
  const baseData = dataOf(base);
  const localData = dataOf(local);
  const cloudData = dataOf(cloud);
  if (!baseData || !localData || !cloudData ||
      typeof baseData.notes !== 'string' ||
      typeof localData.notes !== 'string' ||
      typeof cloudData.notes !== 'string') return null;
  const withoutNotes = (value) => {
    const copy = { ...value };
    delete copy.notes;
    return copy;
  };
  if (canonicalJson(withoutNotes(baseData)) !== canonicalJson(withoutNotes(localData)) ||
      canonicalJson(withoutNotes(baseData)) !== canonicalJson(withoutNotes(cloudData))) return null;
  if (localData.notes === cloudData.notes) return { ...localData };
  const entries = [];
  for (const value of [cloudData.notes, localData.notes]) {
    const normalized = value.trim();
    if (normalized && !entries.includes(normalized)) entries.push(normalized);
  }
  return { ...baseData, notes: entries.join('\n') };
}

/**
 * Inputs:
 * - baseline: last verified common snapshot [{id,data,version?}]
 * - local: current device records [{id,...data}]
 * - cloud: active records [{record_key,data,version}] and tombstones
 *   [{record_key,version,deleted_at}]
 *
 * Output actions are proposals only. A caller must execute them with
 * version guards, verify results, then atomically persist the next baseline.
 */
export function planThreeWayReconciliation({ baseline, local, cloud, tombstones = [] }) {
  const base = indexRows(baseline, 'Baseline');
  const device = indexRows(local, 'Local records');
  const remoteRows = (cloud || []).map((row) => ({
    id: row.record_key ?? row.id, data: row.data ?? row, version: row.version,
    deleted_at: null
  }));
  const deletedRows = (tombstones || []).map((row) => ({
    id: row.record_key ?? row.id, data: null, version: row.version,
    deleted_at: row.deleted_at || true
  }));
  const remote = indexRows([...remoteRows, ...deletedRows], 'Cloud records');
  const ids = new Set([...base.keys(), ...device.keys(), ...remote.keys()]);
  const actions = { createCloud: [], updateCloud: [], deleteCloud: [], createLocal: [], updateLocal: [], deleteLocal: [], conflicts: [], unchanged: [] };

  for (const id of ids) {
    const b = base.get(id), l = device.get(id), r = remote.get(id);
    const localExists = Boolean(l), cloudExists = Boolean(r && !isDeleted(r));
    const cloudDeleted = Boolean(r && isDeleted(r));
    const localChanged = b ? (!localExists || !sameData(l, b)) : localExists;
    const cloudChanged = b ? (cloudDeleted || !cloudExists || !sameData(r, b)) : cloudExists || cloudDeleted;

    if (!b) {
      if (localExists && !r) actions.createCloud.push({ id, data: l });
      else if (!localExists && cloudExists) actions.createLocal.push({ id, data: r.data, version: r.version });
      else if (localExists && cloudExists) {
        if (sameData(l, r)) actions.unchanged.push(id);
        else actions.conflicts.push({ id, reason: 'same_id_different_new_records', local: l, cloud: r.data, version: r.version });
      } else if (cloudDeleted && localExists) {
        actions.conflicts.push({ id, reason: 'local_new_record_cloud_deleted', local: l, cloud: null, version: r.version });
      } else if (cloudDeleted) actions.unchanged.push(id);
      continue;
    }

    if (!localChanged && !cloudChanged) { actions.unchanged.push(id); continue; }
    if (localChanged && !cloudChanged) {
      if (!localExists) actions.deleteCloud.push({ id, expectedVersion: r.version });
      else actions.updateCloud.push({ id, data: l, expectedVersion: r.version });
      continue;
    }
    if (!localChanged && cloudChanged) {
      if (cloudDeleted) actions.deleteLocal.push({ id, expectedBaseline: b });
      else if (!localExists) actions.createLocal.push({ id, data: r.data, version: r.version });
      else actions.updateLocal.push({ id, data: r.data, version: r.version, expectedBaseline: b });
      continue;
    }
    if (!localExists && cloudDeleted) { actions.unchanged.push(id); continue; }
    if (localExists && cloudExists && sameData(l, r)) { actions.unchanged.push(id); continue; }
    if (localExists && cloudExists) {
      const merged = mergeConcurrentNotes(b, l, r);
      if (merged) {
        actions.updateCloud.push({ id, data: merged, expectedVersion: r.version, mergedConcurrentNotes: true });
        actions.updateLocal.push({ id, data: merged, version: r.version, expectedBaseline: { data: dataOf(l) }, mergedConcurrentNotes: true });
        continue;
      }
    }
    actions.conflicts.push({
      id,
      reason: !localExists && cloudExists ? 'local_delete_cloud_edit' :
        localExists && cloudDeleted ? 'local_edit_cloud_delete' : 'both_sides_changed',
      local: l || null, cloud: cloudExists ? r.data : null, version: r?.version ?? null
    });
  }

  const counts = Object.fromEntries(Object.entries(actions).map(([key, value]) => [key, value.length]));
  return Object.freeze({
    actions: Object.freeze(actions),
    counts: Object.freeze(counts),
    safeToApply: actions.conflicts.length === 0
  });
}
