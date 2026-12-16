import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalRecordAdapters } from './local-record-adapters.mjs';

function fixture() {
  let events = [
    { id: 'a1', type: 'Reunión', title: 'Uno' },
    { id: 'v1', type: 'Próxima visita', title: 'Visita' },
    { id: 'a2', type: 'Discurso', title: 'Dos' }
  ];
  let organizer = [{ id: 'o1', title: 'Pendiente' }];
  const calls = [];
  const bridge = {
    readEvents() { return structuredClone(events); },
    replaceEvents(rows) { events = structuredClone(rows); calls.push('events-write'); return true; },
    readOrganizerRows() { return structuredClone(organizer); },
    replaceOrganizerRows(rows) { organizer = structuredClone(rows); calls.push('organizer-write'); return true; },
    async backupEvents() { calls.push('backup'); return 'backup-ok'; }
  };
  return { adapters: createLocalRecordAdapters({ bridge }), get events() { return events; }, get organizer() { return organizer; }, calls };
}

test('reads agenda modules from the shared events array without reordering', async () => {
  const f = fixture();
  assert.deepEqual((await f.adapters.readLocal('agenda')).map((row) => row.id), ['a1', 'a2']);
  assert.deepEqual((await f.adapters.readLocal('next_visit')).map((row) => row.id), ['v1']);
  assert.deepEqual(f.events.map((row) => row.id), ['a1', 'v1', 'a2']);
});

test('creates, updates in place, and deletes one agenda record only', async () => {
  const f = fixture();
  await f.adapters.writeLocalRecord('agenda', 'a3', { id: 'a3', type: 'Discurso', title: 'Tres' }, { mode: 'create' });
  const before = f.events.map((row) => row.id);
  await f.adapters.writeLocalRecord('agenda', 'a1', { id: 'a1', type: 'Reunión', title: 'Editado' }, {
    mode: 'update', expectedBaseline: { id: 'a1', data: { type: 'Reunión', title: 'Uno' }, version: 1 }
  });
  assert.deepEqual(f.events.map((row) => row.id), before);
  assert.equal(f.events[0].title, 'Editado');
  await f.adapters.removeLocalRecord('agenda', 'a3', {
    expectedBaseline: { id: 'a3', data: { type: 'Discurso', title: 'Tres' }, version: 1 }
  });
  assert.deepEqual(f.events.map((row) => row.id), ['a1', 'v1', 'a2']);
});

test('refuses to overwrite a locally changed record', async () => {
  const f = fixture();
  await assert.rejects(f.adapters.writeLocalRecord('agenda', 'a1', {
    id: 'a1', type: 'Reunión', title: 'Nube'
  }, {
    mode: 'update', expectedBaseline: { id: 'a1', data: { type: 'Reunión', title: 'Old' }, version: 1 }
  }), /cambió desde la última sincronización/);
  assert.equal(f.events[0].title, 'Uno');
  assert.deepEqual(f.calls, []);
});

test('keeps Próxima visita isolated and rejects cross-module records', async () => {
  const f = fixture();
  await assert.rejects(f.adapters.writeLocalRecord('agenda', 'v2', {
    id: 'v2', type: 'Próxima visita', title: 'No'
  }, { mode: 'create' }), /no puede guardarse en Agenda/);
  await f.adapters.writeLocalRecord('next_visit', 'v2', {
    id: 'v2', type: 'Próxima visita', title: 'Nueva visita'
  }, { mode: 'create' });
  assert.deepEqual(f.events.map((row) => row.id), ['a1', 'v1', 'a2', 'v2']);
});

test('uses Mi Organizador storage and verifies row-scoped updates', async () => {
  const f = fixture();
  await f.adapters.writeLocalRecord('mi_organizer', 'o2', { id: 'o2', title: 'Nuevo' }, { mode: 'create' });
  await f.adapters.writeLocalRecord('mi_organizer', 'o1', { id: 'o1', title: 'Actualizado' }, {
    mode: 'update', expectedBaseline: { id: 'o1', data: { title: 'Pendiente' }, version: 1 }
  });
  assert.deepEqual(f.organizer, [{ id: 'o1', title: 'Actualizado' }, { id: 'o2', title: 'Nuevo' }]);
  assert.deepEqual(f.calls, ['organizer-write', 'organizer-write']);
});

test('backs up the complete local application data before mutations', async () => {
  const f = fixture();
  assert.equal(await f.adapters.backupLocal('agenda'), 'backup-ok');
  assert.deepEqual(f.calls, ['backup']);
});
