import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyncBaselineStore } from './sync-baseline.mjs';

function fixture() {
  const rows = new Map();
  const storage = {
    async get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : null; },
    async compareAndPut(key, expectedRevision, value) {
      const current = rows.get(key);
      if ((current?.revision || 0) !== expectedRevision) return false;
      rows.set(key, structuredClone(value));
      return true;
    }
  };
  return { store: createSyncBaselineStore({ storage }), rows };
}
const receipt = { verified: true, remoteReadBack: true, localReadBack: true };

test('starts without a baseline and commits a verified common snapshot', async () => {
  const { store } = fixture();
  assert.equal(await store.load('org', 'agenda'), null);
  const saved = await store.commitVerifiedSnapshot({
    organizationId: 'org', moduleKey: 'agenda',
    records: [{ id: 'a', data: { title: 'Shared' }, version: 3 }],
    expectedRevision: 0, verification: receipt
  });
  assert.equal(saved.revision, 1);
  assert.equal((await store.load('org', 'agenda')).records[0].id, 'a');
});

test('refuses to advance without both remote and local read-back', async () => {
  const { store, rows } = fixture();
  await assert.rejects(store.commitVerifiedSnapshot({
    organizationId: 'org', moduleKey: 'agenda', records: [],
    expectedRevision: 0,
    verification: { verified: true, remoteReadBack: true, localReadBack: false }
  }), /verified remote and local read-back/);
  assert.equal(rows.size, 0);
});

test('atomically rejects a stale revision', async () => {
  const { store } = fixture();
  await store.commitVerifiedSnapshot({
    organizationId: 'org', moduleKey: 'agenda', records: [{ id: 'a' }],
    expectedRevision: 0, verification: receipt
  });
  await assert.rejects(store.commitVerifiedSnapshot({
    organizationId: 'org', moduleKey: 'agenda', records: [{ id: 'b' }],
    expectedRevision: 0, verification: receipt
  }), /baseline changed/);
});

test('concurrent commits using the same revision cannot both win', async () => {
  const { store } = fixture();
  const results = await Promise.allSettled([
    store.commitVerifiedSnapshot({ organizationId: 'org', moduleKey: 'agenda', records: [{ id: 'a' }], expectedRevision: 0, verification: receipt }),
    store.commitVerifiedSnapshot({ organizationId: 'org', moduleKey: 'agenda', records: [{ id: 'b' }], expectedRevision: 0, verification: receipt })
  ]);
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(results.filter((item) => item.status === 'rejected').length, 1);
  assert.equal((await store.load('org', 'agenda')).revision, 1);
});

test('rejects duplicate ids and invalid baseline keys', async () => {
  const { store } = fixture();
  await assert.rejects(store.commitVerifiedSnapshot({
    organizationId: 'org', moduleKey: 'agenda',
    records: [{ id: 'a' }, { id: 'a' }],
    expectedRevision: 0, verification: receipt
  }), /Duplicate baseline id/);
  await assert.rejects(store.load('', 'agenda'), /organizationId/);
});

test('keeps baselines isolated by organization and module', async () => {
  const { store } = fixture();
  await store.commitVerifiedSnapshot({
    organizationId: 'org1', moduleKey: 'agenda', records: [{ id: 'a' }],
    expectedRevision: 0, verification: receipt
  });
  assert.equal(await store.load('org2', 'agenda'), null);
  assert.equal(await store.load('org1', 'next_visit'), null);
});
