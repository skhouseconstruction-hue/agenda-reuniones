import test from 'node:test';
import assert from 'node:assert/strict';
import { partitionAgendaEvents, combineAgendaEvents } from './event-module-mapper.mjs';

test('partitions Próxima visita from other meeting events and preserves objects and IDs', () => {
  const meeting = { id: 10, type: 'Reunión', date: '2026-12-20' };
  const visit = { id: 'v-1', type: 'Próxima visita', nextVisit: { prec: [] } };
  const result = partitionAgendaEvents([meeting, visit]);
  assert.deepEqual(result.agenda, [meeting]);
  assert.deepEqual(result.next_visit, [visit]);
  assert.equal(result.agenda[0], meeting);
  assert.equal(result.next_visit[0].id, 'v-1');
});

test('does not mutate the source array or event objects', () => {
  const events = [{ id: 'a', type: 'Reunión' }, { id: 'b', type: 'Próxima visita' }];
  const before = structuredClone(events);
  partitionAgendaEvents(events);
  assert.deepEqual(events, before);
});

test('combines module arrays without changing record IDs', () => {
  const agenda = [{ id: 'a', type: 'Reunión' }];
  const next_visit = [{ id: 'b', type: 'Próxima visita' }];
  assert.deepEqual(combineAgendaEvents({ agenda, next_visit }), [...agenda, ...next_visit]);
});

test('rejects duplicate IDs before data can be split or combined', () => {
  assert.throws(() => partitionAgendaEvents([{ id: 'x' }, { id: 'x' }]), /Duplicate event id/);
  assert.throws(() => combineAgendaEvents({
    agenda: [{ id: 'x' }], next_visit: [{ id: 'x' }]
  }), /Duplicate event id across modules/);
});

test('rejects malformed records instead of silently dropping them', () => {
  assert.throws(() => partitionAgendaEvents([{ type: 'Reunión' }]), /non-empty id/);
  assert.throws(() => partitionAgendaEvents([null]), /must be an object/);
});
