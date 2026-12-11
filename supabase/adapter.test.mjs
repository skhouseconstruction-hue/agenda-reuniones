import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgendaSyncAdapter } from './adapter.js';

function makeClient() {
  const calls = [];
  const client = {
    from(table) {
      const query = {
        insert(payload) { calls.push({ method: 'insert', table, payload }); return this; },
        update(payload) { calls.push({ method: 'update', table, payload }); return this; },
        upsert() { calls.push({ method: 'upsert', table }); return this; },
        delete() { calls.push({ method: 'delete', table }); return this; },
        select(columns) { calls.push({ method: 'select', table, columns }); return this; },
        eq(column, value) { calls.push({ method: 'eq', table, column, value }); return this; },
        single() { return Promise.resolve({ data: { id: 'record-1' }, error: null }); },
        then(resolve) { resolve({ data: [], error: null }); }
      };
      return query;
    },
    channel() { throw new Error('not used in write tests'); }
  };
  return { client, calls };
}

test('createRecord performs INSERT only and preserves organization scope', async () => {
  const { client, calls } = makeClient();
  const adapter = createAgendaSyncAdapter({ client, organizationId: ' org-1 ' });
  await adapter.createRecord('agenda', 'event-1', { title: 'Meeting' });
  assert.ok(calls.some((call) => call.method === 'insert'));
  assert.ok(!calls.some((call) => call.method === 'update' || call.method === 'upsert'));
  assert.deepEqual(calls.find((call) => call.method === 'insert').payload, {
    organization_id: 'org-1',
    module_key: 'agenda',
    record_key: 'event-1',
    data: { title: 'Meeting' }
  });
});

test('updateRecord performs UPDATE only and filters the exact record', async () => {
  const { client, calls } = makeClient();
  const adapter = createAgendaSyncAdapter({ client, organizationId: 'org-1' });
  await adapter.updateRecord('agenda', 'event-1', { title: 'Updated' });
  assert.ok(calls.some((call) => call.method === 'update'));
  assert.ok(!calls.some((call) => call.method === 'insert' || call.method === 'upsert'));
  assert.deepEqual(
    calls.filter((call) => call.method === 'eq').map(({ column, value }) => [column, value]),
    [
      ['organization_id', 'org-1'],
      ['module_key', 'agenda'],
      ['record_key', 'event-1']
    ]
  );
  assert.deepEqual(calls.find((call) => call.method === 'update').payload, {
    data: { title: 'Updated' }
  });
});

test('write methods reject invalid payloads before contacting the database', async () => {
  const { client, calls } = makeClient();
  const adapter = createAgendaSyncAdapter({ client, organizationId: 'org-1' });
  await assert.rejects(adapter.createRecord('agenda', 'event-1', []), TypeError);
  await assert.rejects(adapter.updateRecord('agenda', 'event-1', null), TypeError);
  await assert.rejects(adapter.createRecord('', 'event-1', {}), TypeError);
  assert.equal(calls.length, 0);
});

test('database permission errors are returned to the caller, not bypassed', async () => {
  const permissionError = { code: '42501', message: 'row-level security policy violation' };
  const client = {
    from() {
      return {
        insert() { return this; },
        select() { return this; },
        single() { return Promise.resolve({ data: null, error: permissionError }); }
      };
    },
    channel() {}
  };
  const adapter = createAgendaSyncAdapter({ client, organizationId: 'org-1' });
  await assert.rejects(adapter.createRecord('agenda', 'event-1', {}), (error) => error === permissionError);
});
