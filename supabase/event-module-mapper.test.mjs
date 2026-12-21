import test from 'node:test';
import assert from 'node:assert/strict';
import { partitionAgendaEvents, combineAgendaEvents, appendModuleRecordsPreservingOrder } from './event-module-mapper.mjs';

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


test('appends cloud-only records while preserving the exact existing event order', () => {
  const meeting = { id: 'm1', type: 'Reunión' };
  const visit = { id: 'v1', type: 'Próxima visita' };
  const anotherMeeting = { id: 'm2', type: 'Asamblea' };
  const cloudVisit = { id: 'v2', type: 'Próxima visita' };
  const source = [meeting, visit, anotherMeeting];
  const result = appendModuleRecordsPreservingOrder(source, 'next_visit', [visit, cloudVisit]);
  assert.deepEqual(result, [meeting, visit, anotherMeeting, cloudVisit]);
  assert.equal(result[0], meeting);
  assert.equal(result[1], visit);
});

test('refuses to overwrite or remove an existing local record during cloud application', () => {
  const existing = { id: 'v1', type: 'Próxima visita', notes: 'local' };
  assert.throws(
    () => appendModuleRecordsPreservingOrder([existing], 'next_visit', [
      { id: 'v1', type: 'Próxima visita', notes: 'cloud' }
    ]),
    /would be overwritten/
  );
  assert.throws(
    () => appendModuleRecordsPreservingOrder([existing], 'next_visit', []),
    /would be removed/
  );
});


test('rejects cloud records routed to the wrong shared module', () => {
  assert.throws(
    () => appendModuleRecordsPreservingOrder([], 'agenda', [
      { id: 'v1', type: 'Próxima visita' }
    ]),
    /cannot be stored in agenda/
  );
  assert.throws(
    () => appendModuleRecordsPreservingOrder([], 'next_visit', [
      { id: 'm1', type: 'Reunión' }
    ]),
    /must use the Próxima visita event type/
  );
});

test('does not report a false overwrite when JSON object property order differs', () => {
  const existing = { id: 'v1', type: 'Próxima visita', nextVisit: { first: 1, second: 2 } };
  const cloudEquivalent = { nextVisit: { second: 2, first: 1 }, type: 'Próxima visita', id: 'v1' };
  assert.deepEqual(
    appendModuleRecordsPreservingOrder([existing], 'next_visit', [cloudEquivalent]),
    [existing]
  );
});
