import test from 'node:test';
import assert from 'node:assert/strict';
import { planThreeWayReconciliation } from './reconciliation.mjs';

const base = [{ id: 'a', data: { title: 'Original' }, version: 1 }];

test('plans a new local record for cloud creation without writing', () => {
  const plan = planThreeWayReconciliation({ baseline: [], local: [{ id: 'new', title: 'Local' }], cloud: [] });
  assert.deepEqual(plan.actions.createCloud, [{ id: 'new', data: { id: 'new', title: 'Local' } }]);
  assert.equal(plan.safeToApply, true);
});

test('plans cloud-only records for local creation', () => {
  const plan = planThreeWayReconciliation({
    baseline: [], local: [], cloud: [{ record_key: 'r', data: { title: 'Remote' }, version: 4 }]
  });
  assert.deepEqual(plan.actions.createLocal, [{ id: 'r', data: { title: 'Remote' }, version: 4 }]);
});

test('plans a version-guarded cloud update when only local changed', () => {
  const plan = planThreeWayReconciliation({
    baseline: base, local: [{ id: 'a', title: 'Edited locally' }],
    cloud: [{ record_key: 'a', data: { title: 'Original' }, version: 7 }]
  });
  assert.deepEqual(plan.actions.updateCloud, [{ id: 'a', data: { id: 'a', title: 'Edited locally' }, expectedVersion: 7 }]);
  assert.equal(plan.safeToApply, true);
});

test('plans a version-guarded cloud tombstone when only local deleted', () => {
  const plan = planThreeWayReconciliation({
    baseline: base, local: [],
    cloud: [{ record_key: 'a', data: { title: 'Original' }, version: 9 }]
  });
  assert.deepEqual(plan.actions.deleteCloud, [{ id: 'a', expectedVersion: 9 }]);
});

test('plans local deletion when only cloud tombstoned', () => {
  const plan = planThreeWayReconciliation({
    baseline: base, local: [{ id: 'a', title: 'Original' }], cloud: [],
    tombstones: [{ record_key: 'a', version: 3, deleted_at: '2026-12-14T00:00:00Z' }]
  });
  assert.equal(plan.actions.deleteLocal.length, 1);
  assert.equal(plan.actions.deleteLocal[0].id, 'a');
});

test('blocks simultaneous edits and does not choose a winner', () => {
  const plan = planThreeWayReconciliation({
    baseline: base, local: [{ id: 'a', title: 'Local edit' }],
    cloud: [{ record_key: 'a', data: { title: 'Cloud edit' }, version: 2 }]
  });
  assert.equal(plan.safeToApply, false);
  assert.equal(plan.actions.conflicts[0].reason, 'both_sides_changed');
  assert.equal(plan.actions.updateCloud.length, 0);
  assert.equal(plan.actions.updateLocal.length, 0);
});

test('blocks local delete versus cloud edit', () => {
  const plan = planThreeWayReconciliation({
    baseline: base, local: [],
    cloud: [{ record_key: 'a', data: { title: 'Cloud edit' }, version: 2 }]
  });
  assert.equal(plan.actions.conflicts[0].reason, 'local_delete_cloud_edit');
});

test('blocks local edit versus cloud delete', () => {
  const plan = planThreeWayReconciliation({
    baseline: base, local: [{ id: 'a', title: 'Local edit' }], cloud: [],
    tombstones: [{ record_key: 'a', version: 2, deleted_at: '2026-12-14T00:00:00Z' }]
  });
  assert.equal(plan.actions.conflicts[0].reason, 'local_edit_cloud_delete');
});

test('accepts equivalent JSON despite property order', () => {
  const plan = planThreeWayReconciliation({
    baseline: [{ id: 'a', data: { one: 1, two: 2 } }],
    local: [{ id: 'a', one: 1, two: 2 }],
    cloud: [{ record_key: 'a', data: { two: 2, one: 1 }, version: 5 }]
  });
  assert.deepEqual(plan.actions.unchanged, ['a']);
});

test('rejects duplicate or unidentified records', () => {
  assert.throws(() => planThreeWayReconciliation({
    baseline: [], local: [{ id: 'x' }, { id: 'x' }], cloud: []
  }), /duplicate id/);
  assert.throws(() => planThreeWayReconciliation({
    baseline: [], local: [{}], cloud: []
  }), /valid id/);
});

test('blocks a new local record that collides with an existing cloud tombstone', () => {
  const plan = planThreeWayReconciliation({
    baseline: [], local: [{ id: 'a', title: 'Recreated locally' }], cloud: [],
    tombstones: [{ record_key: 'a', version: 8, deleted_at: '2026-12-14T00:00:00Z' }]
  });
  assert.equal(plan.safeToApply, false);
  assert.equal(plan.actions.conflicts[0].reason, 'local_new_record_cloud_deleted');
});
