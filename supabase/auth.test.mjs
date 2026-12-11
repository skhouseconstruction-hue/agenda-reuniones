import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgendaAuth } from './auth.mjs';

function makeClient() {
  const calls = [];
  let listener;
  const client = {
    auth: {
      async signInWithPassword(credentials) {
        calls.push(['signInWithPassword', credentials]);
        return { data: { user: { id: 'u1' }, session: { user: { id: 'u1' }, access_token: 'test-only' } }, error: null };
      },
      async resetPasswordForEmail(email, options) {
        calls.push(['resetPasswordForEmail', email, options]);
        return { error: null };
      },
      async getSession() {
        calls.push(['getSession']);
        return { data: { session: { user: { id: 'u1' } } }, error: null };
      },
      onAuthStateChange(callback) {
        listener = callback;
        return { data: { subscription: { unsubscribe() { calls.push(['unsubscribe']); } } } };
      },
      async signOut(options) {
        calls.push(['signOut', options]);
        return { error: null };
      }
    },
    from(table) {
      calls.push(['from', table]);
      return {
        select(columns) {
          calls.push(['select', columns]);
          return this;
        },
        eq(key, value) {
          calls.push(['eq', key, value]);
          return this;
        },
        then(resolve) {
          resolve({ data: [{ organization_id: 'org1', status: 'active', organizations: { id: 'org1', name: 'Agenda' } }], error: null });
        }
      };
    }
  };
  return { client, calls, emit: (...args) => listener?.(...args) };
}

test('sign in normalizes email and returns the authenticated user', async () => {
  const { client, calls } = makeClient();
  const auth = createAgendaAuth({ client });
  const result = await auth.signIn(' PERSON@EXAMPLE.COM ', 'password');
  assert.equal(result.user.id, 'u1');
  assert.equal(Object.hasOwn(result, 'session'), false);
  assert.equal(calls[0][1].email, 'person@example.com');
  assert.equal(calls[0][1].password, 'password');
});

test('rejects malformed email and empty password before calling Auth', async () => {
  const { client, calls } = makeClient();
  const auth = createAgendaAuth({ client });
  await assert.rejects(auth.signIn('bad-email', 'password'), TypeError);
  await assert.rejects(auth.signIn('person@example.com', ''), TypeError);
  assert.equal(calls.length, 0);
});

test('restores the current session without copying tokens into app storage', async () => {
  const { client } = makeClient();
  const auth = createAgendaAuth({ client });
  const result = await auth.restoreSession();
  assert.equal(result.user.id, 'u1');
  assert.equal(Object.hasOwn(result, 'session'), false);
});

test('password reset accepts HTTPS redirect and normalizes email', async () => {
  const { client, calls } = makeClient();
  const auth = createAgendaAuth({ client });
  await auth.requestPasswordReset(' PERSON@EXAMPLE.COM ', 'https://agenda.example/reset');
  assert.deepEqual(calls[0], [
    'resetPasswordForEmail',
    'person@example.com',
    { redirectTo: 'https://agenda.example/reset' }
  ]);
});

test('password reset rejects insecure external redirects before calling Auth', async () => {
  const { client, calls } = makeClient();
  const auth = createAgendaAuth({ client });
  await assert.rejects(
    auth.requestPasswordReset('person@example.com', 'http://example.com/reset'),
    TypeError
  );
  assert.equal(calls.length, 0);
});

test('forwards auth state changes and exposes unsubscribe', () => {
  const { client, emit, calls } = makeClient();
  const auth = createAgendaAuth({ client });
  let received;
  const subscription = auth.onSessionChange((state) => { received = state; });
  emit('SIGNED_IN', { user: { id: 'u1' } });
  assert.equal(received.event, 'SIGNED_IN');
  assert.equal(received.user.id, 'u1');
  assert.equal(Object.hasOwn(received, 'session'), false);
  subscription.unsubscribe();
  assert.equal(calls.at(-1)[0], 'unsubscribe');
});

test('sign out is scoped to the current device session', async () => {
  const { client, calls } = makeClient();
  const auth = createAgendaAuth({ client });
  await auth.signOut();
  assert.deepEqual(calls[0], ['signOut', { scope: 'local' }]);
});

test('organization listing requires a session and uses the membership RLS table', async () => {
  const { client, calls } = makeClient();
  const auth = createAgendaAuth({ client });
  const organizations = await auth.listMyOrganizations();
  assert.equal(organizations[0].organization_id, 'org1');
  assert.ok(calls.some((call) => call[0] === 'from' && call[1] === 'organization_members'));
});
