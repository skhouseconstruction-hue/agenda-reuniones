import test from 'node:test';
import assert from 'node:assert/strict';
import { createSafeModuleSync } from './module-sync.mjs';

function fixture({ local = [], cloud = [] } = {}) {
  const calls = [];
  const state = { agenda: structuredClone(local), next_visit: [], mi_organizer: structuredClone(local) };
  const remote = cloud.map((row) => ({
    module_key: row.module_key || 'agenda',
    ...row
  }));
  const adapter = {
    async pullModule(moduleKey) {
      return structuredClone(remote.filter((row) => row.module_key === moduleKey));
    },
    async createRecord(moduleKey, id, data) {
      calls.push({ moduleKey, id, data });
      remote.push({ module_key: moduleKey, record_key: id, data, version: 1 });
    }
  };
  const sync = createSafeModuleSync({
    adapter, moduleKeys: ['agenda', 'next_visit', 'mi_organizer'],
    async readLocal(moduleKey) { return state[moduleKey]; },
    async writeLocal(moduleKey, records) { state[moduleKey] = records; }
  });
  return { sync, calls, state };
}

test('preview reports local-only and cloud-only records without modifying either side', async () => {
  const { sync, calls, state } = fixture({
    local: [{ id: 'a', title: 'Local' }],
    cloud: [{ record_key: 'b', data: { id: 'b', title: 'Cloud' }, version: 1 }]
  });
  const report = await sync.preview();
  assert.equal(report.totals.localOnly, 1);
  assert.equal(report.totals.cloudOnly, 1);
  assert.equal(calls.length, 0);
  assert.deepEqual(state.agenda, [{ id: 'a', title: 'Local' }]);
});

test('publishes only local-only records after explicit request', async () => {
  const { sync, calls } = fixture({ local: [{ id: 'a', title: 'Local' }] });
  const result = await sync.publishLocalOnly();
  assert.equal(result.count, 1);
  assert.equal(calls[0].id, 'a');
});

test('blocks publication when the same id has different local and cloud data', async () => {
  const { sync, calls } = fixture({
    local: [{ id: 'a', title: 'Local' }],
    cloud: [{ record_key: 'a', data: { id: 'a', title: 'Cloud' }, version: 2 }]
  });
  await assert.rejects(sync.publishLocalOnly(), /conflictos/);
  assert.equal(calls.length, 0);
});

test('applies cloud-only records without replacing existing local records', async () => {
  const { sync, state } = fixture({
    local: [{ id: 'a', title: 'Local' }],
    cloud: [{ record_key: 'b', data: { id: 'b', title: 'Cloud' }, version: 1 }]
  });
  const result = await sync.applyCloudOnly();
  assert.equal(result.count, 1);
  assert.deepEqual(state.agenda, [
    { id: 'a', title: 'Local' },
    { id: 'b', title: 'Cloud' }
  ]);
});

test('rejects duplicate local ids before any remote write', async () => {
  const { sync, calls } = fixture({
    local: [{ id: 'a' }, { id: 'a' }]
  });
  await assert.rejects(sync.preview(), /duplicate id/);
  assert.equal(calls.length, 0);
});

test('treats JSON objects with different property order as identical', async () => {
  const { sync } = fixture({
    local: [{ id: 'same', title: 'Agenda', nested: { first: 1, second: 2 } }],
    cloud: [{
      record_key: 'same',
      data: { nested: { second: 2, first: 1 }, title: 'Agenda', id: 'same' },
      version: 3
    }]
  });
  const report = await sync.preview();
  assert.equal(report.totals.identical, 1);
  assert.equal(report.totals.conflicts, 0);
  assert.equal(report.totals.localOnly, 0);
  assert.equal(report.totals.cloudOnly, 0);
});

test('fills blank Mi Organizador fields from cloud without overwriting local content', async () => {
  const local = [{ id: 'mo-test', task: '', date: '', status: 'Inicio', notes: '' }];
  const cloud = [{
    module_key: 'mi_organizer', record_key: 'mo-test',
    data: { id: 'mo-test', task: 'Pendiente completo', date: '2026-12-16', status: 'Inicio', notes: 'Nota completa' },
    version: 2
  }];
  const f = fixture({ local, cloud });
  const report = await f.sync.preview();
  assert.equal(report.totals.conflicts, 0);
  assert.equal(report.totals.cloudUpdates, 1);
  const applied = await f.sync.applyCloudOnly();
  assert.equal(applied.count, 1);
  assert.equal(f.state.mi_organizer[0].task, 'Pendiente completo');
  assert.equal(f.state.mi_organizer[0].date, '2026-12-16');
  assert.equal(f.state.mi_organizer[0].notes, 'Nota completa');
});

test('keeps true Mi Organizador conflicts when both sides have different nonblank values', async () => {
  const local = [{ id: 'mo-test', task: 'Título local', date: '', status: 'Inicio', notes: '' }];
  const cloud = [{
    module_key: 'mi_organizer', record_key: 'mo-test',
    data: { id: 'mo-test', task: 'Título nube', date: '2026-12-16', status: 'Inicio', notes: '' },
    version: 2
  }];
  const f = fixture({ local, cloud });
  const report = await f.sync.preview();
  assert.equal(report.totals.conflicts, 1);
  assert.equal(report.totals.cloudUpdates, 0);
});
