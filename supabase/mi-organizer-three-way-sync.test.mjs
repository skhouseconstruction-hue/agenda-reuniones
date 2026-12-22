import test from 'node:test';
import assert from 'node:assert/strict';
import { createMiOrganizerThreeWaySync } from './mi-organizer-three-way-sync.mjs';
import { createSyncBaselineStore } from './sync-baseline.mjs';

function fixture({ baseline = [], local = [], cloud = [], tombstones = [] } = {}) {
  let rows = structuredClone(local);
  const remote = structuredClone(cloud);
  const deleted = structuredClone(tombstones);
  const calls = [];
  const baselineRows = new Map();
  const baselineStore = createSyncBaselineStore({
    storage: {
      async get(key) { return structuredClone(baselineRows.get(key) || null); },
      async compareAndPut(key, expected, value) {
        if ((baselineRows.get(key)?.revision || 0) !== expected) return false;
        baselineRows.set(key, structuredClone(value));
        return true;
      }
    }
  });
  if (baseline.length) {
    baselineRows.set('org:mi_organizer_test:p1:mi_organizer', {
      key: 'org:mi_organizer_test:p1:mi_organizer', organizationId: 'org:mi_organizer_test:p1',
      moduleKey: 'mi_organizer', revision: 1, records: structuredClone(baseline)
    });
  }
  const adapter = {
    async pullModule() { return structuredClone(remote); },
    async pullTombstones() { return structuredClone(deleted); },
    async createRecord(moduleKey, id, data) {
      calls.push(['create-cloud', id]);
      remote.push({ record_key: id, data: structuredClone(data), version: 1 });
    },
    async updateRecord(moduleKey, id, data, expectedVersion) {
      calls.push(['update-cloud', id, expectedVersion]);
      const row = remote.find((item) => item.record_key === id);
      if (!row || row.version !== expectedVersion) return null;
      row.data = structuredClone(data);
      row.version += 1;
      return structuredClone(row);
    },
    async removeRecord(moduleKey, id, expectedVersion) {
      calls.push(['delete-cloud', id, expectedVersion]);
      const index = remote.findIndex((item) => item.record_key === id && item.version === expectedVersion);
      if (index < 0) return null;
      const [row] = remote.splice(index, 1);
      const tombstone = { record_key: id, version: row.version + 1, deleted_at: '2026-12-15T00:00:00Z' };
      deleted.push(tombstone);
      return tombstone;
    }
  };
  const bridge = {
    readEvents() { return []; },
    replaceEvents() { throw new Error('Mi Organizador must not rewrite Agenda events.'); },
    readOrganizerRows() { return structuredClone(rows); },
    replaceOrganizerRows(next) { rows = structuredClone(next); calls.push(['local-write']); return true; },
    async backupEvents() { calls.push(['backup']); return 'verified-backup'; }
  };
  const sync = createMiOrganizerThreeWaySync({
    adapter, organizationId: 'org', bridge, recordId: 'p1', baselineStore, tombstonesEnabled: true
  });
  return {
    sync, calls, remote, deleted, baselineRows,
    get localRows() { return rows; }
  };
}

test('uploads a local Mi Organizador edit with a cloud version guard', async () => {
  const f = fixture({
    baseline: [{ id: 'p1', data: { task: 'Original', notes: '' }, version: 1 }],
    local: [{ id: 'p1', task: 'Editado en iPad', notes: '' }],
    cloud: [{ record_key: 'p1', data: { id: 'p1', task: 'Original', notes: '' }, version: 4 }]
  });
  const preview = await f.sync.preview();
  assert.equal(preview.safeToApply, true);
  assert.equal(preview.counts.updateCloud, 1);
  await f.sync.reconcile();
  assert.equal(f.remote[0].data.task, 'Editado en iPad');
  assert.equal(f.remote[0].version, 5);
});

test('downloads a cloud Mi Organizador edit after a verified local backup', async () => {
  const f = fixture({
    baseline: [{ id: 'p1', data: { task: 'Original', notes: '' }, version: 1 }],
    local: [{ id: 'p1', task: 'Original', notes: '' }],
    cloud: [{ record_key: 'p1', data: { id: 'p1', task: 'Editado en Android', notes: '' }, version: 2 }]
  });
  await f.sync.reconcile();
  assert.equal(f.localRows[0].task, 'Editado en Android');
  assert.ok(f.calls.some((call) => call[0] === 'backup'));
});

test('turns a local Mi Organizador removal into a version-guarded cloud tombstone', async () => {
  const f = fixture({
    baseline: [{ id: 'p1', data: { task: 'Pendiente', notes: '' }, version: 1 }],
    local: [],
    cloud: [{ record_key: 'p1', data: { id: 'p1', task: 'Pendiente', notes: '' }, version: 3 }]
  });
  await assert.rejects(f.sync.reconcile(), /deletion sync is blocked/);
  assert.equal(f.remote.length, 1);
  assert.equal(f.deleted.length, 0);
  assert.equal(f.calls.length, 0);
});

test('applies a cloud tombstone locally after a verified backup', async () => {
  const f = fixture({
    baseline: [{ id: 'p1', data: { task: 'Pendiente', notes: '' }, version: 1 }],
    local: [{ id: 'p1', task: 'Pendiente', notes: '' }],
    cloud: [],
    tombstones: [{ record_key: 'p1', version: 2, deleted_at: '2026-12-15T00:00:00Z' }]
  });
  await assert.rejects(f.sync.reconcile(), /deletion sync is blocked/);
  assert.equal(f.localRows.length, 1);
  assert.equal(f.calls.length, 0);
});

test('does not choose a winner when both devices changed the same pending', async () => {
  const f = fixture({
    baseline: [{ id: 'p1', data: { task: 'Original', notes: '' }, version: 1 }],
    local: [{ id: 'p1', task: 'Cambio local', notes: '' }],
    cloud: [{ record_key: 'p1', data: { id: 'p1', task: 'Cambio remoto', notes: '' }, version: 2 }]
  });
  const preview = await f.sync.preview();
  assert.equal(preview.safeToApply, false);
  assert.equal(preview.counts.conflicts, 1);
  await assert.rejects(f.sync.reconcile(), /conflicts require manual review/);
  assert.equal(f.remote[0].data.task, 'Cambio remoto');
  assert.equal(f.localRows[0].task, 'Cambio local');
  assert.equal(f.calls.length, 0);
});

test('scopes preview and reconciliation to the selected test record only', async () => {
  const f = fixture({
    baseline: [{ id: 'p1', data: { task: 'Original', notes: '' }, version: 1 }],
    local: [
      { id: 'p1', task: 'Editado en iPad', notes: '' },
      { id: 'real-1', task: 'Registro real que no debe tocarse', notes: '' }
    ],
    cloud: [
      { record_key: 'p1', data: { id: 'p1', task: 'Original', notes: '' }, version: 4 },
      { record_key: 'real-1', data: { id: 'real-1', task: 'Registro real que no debe tocarse', notes: '' }, version: 7 }
    ]
  });
  const preview = await f.sync.preview();
  assert.equal(preview.counts.updateCloud, 1);
  assert.equal(preview.counts.unchanged, 0);
  await f.sync.reconcile();
  assert.equal(f.remote.find((row) => row.record_key === 'real-1').version, 7);
  assert.equal(f.localRows.find((row) => row.id === 'real-1').task, 'Registro real que no debe tocarse');
});

test('establishes an initial baseline only after identical local and cloud read-back', async () => {
  const f = fixture({
    local: [{ id: 'p1', task: 'PRUEBA SINCRONIZACIÓN EDITAR-ELIMINAR', notes: '' }],
    cloud: [{ record_key: 'p1', data: { id: 'p1', task: 'PRUEBA SINCRONIZACIÓN EDITAR-ELIMINAR', notes: '' }, version: 1 }]
  });
  const result = await f.sync.initializeBaseline();
  assert.equal(result.initialized, true);
  assert.equal(result.modules[0].baselineRevision, 1);
  const preview = await f.sync.preview();
  assert.equal(preview.safeToApply, true);
  assert.equal(preview.counts.unchanged, 1);
  assert.equal(preview.counts.conflicts, 0);
});

test('refuses to establish an initial baseline when local and cloud differ', async () => {
  const f = fixture({
    local: [{ id: 'p1', task: 'Android', notes: '' }],
    cloud: [{ record_key: 'p1', data: { id: 'p1', task: 'Nube', notes: '' }, version: 1 }]
  });
  await assert.rejects(f.sync.initializeBaseline(), /read-back mismatch/);
  assert.equal(f.baselineRows.size, 0);
});

test('merges concurrent notes edits and preserves both device and cloud text', async () => {
  const original = { task: 'PRUEBA SINCRONIZACIÓN EDITAR-ELIMINAR', notes: '', date: '2026-12-17', status: 'Inicio' };
  const f = fixture({
    baseline: [{ id: 'p1', data: original, version: 1 }],
    local: [{ id: 'p1', ...original, notes: 'EDICIÓN DESDE IPAD 02' }],
    cloud: [{ record_key: 'p1', data: { id: 'p1', ...original, notes: 'EDICIÓN DESDE ANDROID 01' }, version: 2 }]
  });
  const preview = await f.sync.preview();
  assert.equal(preview.safeToApply, true);
  assert.equal(preview.counts.conflicts, 0);
  assert.equal(preview.counts.updateCloud, 1);
  assert.equal(preview.counts.updateLocal, 1);
  await f.sync.reconcile();
  const expected = 'EDICIÓN DESDE ANDROID 01\nEDICIÓN DESDE IPAD 02';
  assert.equal(f.remote[0].data.notes, expected);
  assert.equal(f.localRows.find((row) => row.id === 'p1').notes, expected);
});

test('does not auto-merge concurrent notes when another field also changed', async () => {
  const original = { task: 'Original', notes: '', status: 'Inicio' };
  const f = fixture({
    baseline: [{ id: 'p1', data: original, version: 1 }],
    local: [{ id: 'p1', ...original, notes: 'Nota iPad', status: 'En proceso' }],
    cloud: [{ record_key: 'p1', data: { id: 'p1', ...original, notes: 'Nota Android' }, version: 2 }]
  });
  const preview = await f.sync.preview();
  assert.equal(preview.safeToApply, false);
  assert.equal(preview.counts.conflicts, 1);
});
