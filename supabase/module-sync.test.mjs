import test from 'node:test';
import assert from 'node:assert/strict';
import { createSafeModuleSync } from './module-sync.mjs';

function fixture({ local = [], cloud = [] } = {}) {
  const calls = [];
  const state = { local: structuredClone(local) };
  const adapter = {
    async pullModule() { return structuredClone(cloud); },
    async createRecord(moduleKey, id, data) {
      calls.push({ moduleKey, id, data });
      cloud.push({ module_key: moduleKey, record_key: id, data, version: 1 });
    }
  };
  const sync = createSafeModuleSync({
    adapter, moduleKeys: ['agenda', 'next_visit'],
    async readLocal() { return state.local; },
    async writeLocal(_key, records) { state.local = records; }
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
  assert.deepEqual(state.local, [{ id: 'a', title: 'Local' }]);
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
  assert.deepEqual(state.local, [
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
