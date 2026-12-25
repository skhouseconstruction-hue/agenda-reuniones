import test from 'node:test';
import assert from 'node:assert/strict';
import { createThreeWaySync } from './three-way-sync.mjs';
import { createSyncBaselineStore } from './sync-baseline.mjs';

function setup({ baseline = [], local = [], cloud = [], tombstones = [], staleUpdate = false } = {}) {
  const localRows = structuredClone(local);
  const remote = structuredClone(cloud);
  const deleted = structuredClone(tombstones);
  const calls = [];
  const rows = new Map();
  const baselineStore = createSyncBaselineStore({
    storage: {
      async get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : null; },
      async compareAndPut(key, expected, value) {
        if ((rows.get(key)?.revision || 0) !== expected) return false;
        rows.set(key, structuredClone(value));
        return true;
      }
    }
  });
  if (baseline.length) {
    rows.set('org:agenda', { key: 'org:agenda', organizationId: 'org', moduleKey: 'agenda', revision: 1, records: structuredClone(baseline) });
  }
  const adapter = {
    async pullModule() { return structuredClone(remote); },
    async pullTombstones() { return structuredClone(deleted); },
    async createRecord(moduleKey, id, data) {
      calls.push(['create', id]);
      remote.push({ record_key: id, data: structuredClone(data), version: 1 });
      return remote.at(-1);
    },
    async updateRecord(moduleKey, id, data, expectedVersion) {
      calls.push(['update', id, expectedVersion]);
      if (staleUpdate) return null;
      const row = remote.find((item) => item.record_key === id);
      if (!row || row.version !== expectedVersion) return null;
      row.data = structuredClone(data); row.version++;
      return structuredClone(row);
    },
    async removeRecord(moduleKey, id, expectedVersion) {
      calls.push(['delete', id, expectedVersion]);
      const index = remote.findIndex((item) => item.record_key === id && item.version === expectedVersion);
      if (index < 0) return null;
      const [row] = remote.splice(index, 1);
      deleted.push({ record_key: id, version: row.version + 1, deleted_at: '2026-12-14T00:00:00Z' });
      return deleted.at(-1);
    }
  };
  const sync = createThreeWaySync({
    adapter, moduleKeys: ['agenda'], baselineStore, organizationId: 'org',
    tombstonesEnabled: true,
    async readLocal() { return structuredClone(localRows); },
    async writeLocalRecord(moduleKey, id, data, options) {
      calls.push(['local-write', id, options.mode]);
      const index = localRows.findIndex((row) => String(row.id) === id);
      if (options.mode === 'create' && index !== -1) throw new Error('already exists');
      if (options.mode === 'update' && index === -1) throw new Error('missing local row');
      if (index === -1) localRows.push(structuredClone(data));
      else localRows[index] = structuredClone(data);
    },
    async removeLocalRecord(moduleKey, id) {
      calls.push(['local-delete', id]);
      const index = localRows.findIndex((row) => String(row.id) === id);
      if (index !== -1) localRows.splice(index, 1);
    },
    async backupLocal(moduleKey) { calls.push(['backup', moduleKey]); }
  });
  return { sync, calls, localRows, remote, deleted, rows };
}

test('requires explicit tombstone migration confirmation', () => {
  const adapter = { pullModule() {}, pullTombstones() {}, createRecord() {}, updateRecord() {}, removeRecord() {} };
  assert.throws(() => createThreeWaySync({ adapter, tombstonesEnabled: false }), /disabled/);
});

test('preview is read-only and plans a local edit for a version-guarded cloud update', async () => {
  const { sync, calls } = setup({
    baseline: [{ id: 'a', data: { title: 'Original' }, version: 1 }],
    local: [{ id: 'a', title: 'Edited locally' }],
    cloud: [{ record_key: 'a', data: { id: 'a', title: 'Original' }, version: 4 }]
  });
  const report = await sync.preview();
  assert.equal(report.safeToApply, true);
  assert.equal(report.counts.updateCloud, 1);
  assert.equal(calls.length, 0);
});

test('reconcile writes local changes remotely, verifies both sides, then advances baseline', async () => {
  const { sync, calls, remote, rows } = setup({
    baseline: [{ id: 'a', data: { title: 'Original' }, version: 1 }],
    local: [{ id: 'a', title: 'Edited locally' }],
    cloud: [{ record_key: 'a', data: { id: 'a', title: 'Original' }, version: 4 }]
  });
  const result = await sync.reconcile();
  assert.equal(result.applied, true);
  assert.deepEqual(calls[0], ['update', 'a', 4]);
  assert.equal(remote[0].data.title, 'Edited locally');
  assert.equal(rows.get('org:agenda').revision, 2);
  assert.deepEqual(rows.get('org:agenda').records, [{ id: 'a', data: { title: 'Edited locally' }, version: 5 }]);
});

test('backs up before applying cloud-only records locally', async () => {
  const { sync, calls, localRows } = setup({
    local: [],
    cloud: [{ record_key: 'b', data: { id: 'b', title: 'Cloud row' }, version: 2 }]
  });
  const result = await sync.reconcile();
  assert.equal(result.applied, true);
  assert.deepEqual(calls.slice(0, 2), [['backup', 'agenda'], ['local-write', 'b', 'create']]);
  assert.deepEqual(localRows, [{ id: 'b', title: 'Cloud row' }]);
});

test('conflicts stop all writes and do not advance the baseline', async () => {
  const { sync, calls, rows } = setup({
    baseline: [{ id: 'a', data: { title: 'Original' }, version: 1 }],
    local: [{ id: 'a', title: 'Local edit' }],
    cloud: [{ record_key: 'a', data: { title: 'Cloud edit' }, version: 2 }]
  });
  await assert.rejects(sync.reconcile(), /conflicts require manual review/);
  assert.equal(calls.length, 0);
  assert.equal(rows.get('org:agenda').revision, 1);
});

test('aborts on stale cloud version and leaves baseline unchanged', async () => {
  const { sync, calls, rows } = setup({
    baseline: [{ id: 'a', data: { title: 'Original' }, version: 1 }],
    local: [{ id: 'a', title: 'Local edit' }],
    cloud: [{ record_key: 'a', data: { title: 'Original' }, version: 9 }],
    staleUpdate: true
  });
  await assert.rejects(sync.reconcile(), /cloud version changed; update aborted/);
  assert.deepEqual(calls, [['update', 'a', 9]]);
  assert.equal(rows.get('org:agenda').revision, 1);
});


test('initializes a baseline only when local and cloud snapshots are identical', async () => {
  const { sync, rows } = setup({
    local: [{ id: 'a', title: 'Same' }],
    cloud: [{ record_key: 'a', data: { id: 'a', title: 'Same' }, version: 3 }]
  });
  const result = await sync.initializeBaseline();
  assert.deepEqual(result, { initialized: true, modules: [{ moduleKey: 'agenda', baselineRevision: 1, records: 1 }] });
  assert.deepEqual(rows.get('org:agenda').records, [
    { id: 'a', data: { title: 'Same' }, version: 3 }
  ]);
});

test('refuses to initialize a baseline when local and cloud snapshots differ', async () => {
  const { sync, rows } = setup({
    local: [{ id: 'a', title: 'Local' }],
    cloud: [{ record_key: 'a', data: { id: 'a', title: 'Cloud' }, version: 1 }]
  });
  await assert.rejects(sync.initializeBaseline(), /read-back mismatch/);
  assert.equal(rows.has('org:agenda'), false);
});

test('refuses to initialize a baseline when cloud tombstones exist', async () => {
  const { sync, rows } = setup({
    local: [], cloud: [],
    tombstones: [{ record_key: 'deleted', version: 2, deleted_at: '2026-12-14T00:00:00Z' }]
  });
  await assert.rejects(sync.initializeBaseline(), /hay eliminaciones registradas en la nube/);
  assert.equal(rows.has('org:agenda'), false);
});


test('blocks record deletion until attachment lifecycle is integrated', async () => {
  const { sync, calls, rows } = setup({
    baseline: [{ id: 'a', data: { title: 'Original' }, version: 1 }],
    local: [],
    cloud: [{ record_key: 'a', data: { title: 'Original' }, version: 2 }]
  });
  await assert.rejects(sync.reconcile(), /deletion sync is blocked until attachment cleanup/);
  assert.equal(calls.length, 0);
  assert.equal(rows.get('org:agenda').revision, 1);
});

test('initializes a verified cloud-origin baseline while preserving local edits', async () => {
  const { sync, rows, calls, localRows } = setup({
    local: [{ id: 'a', title: 'Edited on iPad' }],
    cloud: [{ record_key: 'a', data: { id: 'a', title: 'Original cloud value' }, version: 7 }]
  });
  const result = await sync.initializeBaselineFromCloud();
  assert.equal(result.source, 'cloud');
  assert.equal(rows.get('org:agenda').revision, 1);
  assert.deepEqual(rows.get('org:agenda').records, [
    { id: 'a', data: { title: 'Original cloud value' }, version: 7 }
  ]);
  assert.deepEqual(localRows, [{ id: 'a', title: 'Edited on iPad' }]);
  assert.equal(calls.length, 0);
  const preview = await sync.preview();
  assert.equal(preview.safeToApply, true);
  assert.equal(preview.counts.updateCloud, 1);
});
