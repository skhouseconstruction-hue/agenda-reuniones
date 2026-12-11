/**
 * Agenda-Reuniones authentication boundary.
 *
 * Isolated preparation only: this module is not imported by the current app.
 * Supabase JS owns session persistence and refresh. Never copy access or
 * refresh tokens into application localStorage or expose privileged server credentials.
 */
export function createAgendaAuth({ client }) {
  if (!client?.auth || typeof client.auth.signInWithPassword !== 'function' ||
      typeof client.auth.getSession !== 'function' ||
      typeof client.auth.onAuthStateChange !== 'function') {
    throw new TypeError('A configured Supabase client with Auth is required.');
  }

  function requireEmail(value) {
    if (typeof value !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) {
      throw new TypeError('A valid email address is required.');
    }
    return value.trim().toLowerCase();
  }

  return Object.freeze({
    async signIn(email, password) {
      const normalizedEmail = requireEmail(email);
      if (typeof password !== 'string' || password.length === 0) {
        throw new TypeError('Password is required.');
      }
      const { data, error } = await client.auth.signInWithPassword({
        email: normalizedEmail,
        password
      });
      if (error) throw error;
      return { user: data.user ?? null };
    },

    async restoreSession() {
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      return data.session
        ? { user: data.session.user ?? null }
        : { user: null };
    },

    async requestPasswordReset(email, redirectTo) {
      const normalizedEmail = requireEmail(email);
      if (typeof redirectTo !== 'string' || !redirectTo.trim()) {
        throw new TypeError('A password-reset redirect URL is required.');
      }
      let parsed;
      try {
        parsed = new URL(redirectTo);
      } catch {
        throw new TypeError('A valid password-reset redirect URL is required.');
      }
      if (parsed.protocol !== 'https:' &&
          !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) {
        throw new TypeError('Password-reset redirects must use HTTPS.');
      }
      const { error } = await client.auth.resetPasswordForEmail(normalizedEmail, {
        redirectTo: parsed.toString()
      });
      if (error) throw error;
    },

    onSessionChange(callback) {
      if (typeof callback !== 'function') {
        throw new TypeError('callback must be a function.');
      }
      const result = client.auth.onAuthStateChange((event, session) => {
        callback({
          event,
          user: session?.user ?? null
        });
      });
      return Object.freeze({
        unsubscribe() {
          result.data?.subscription?.unsubscribe?.();
        }
      });
    },

    async signOut() {
      const { error } = await client.auth.signOut({ scope: 'local' });
      if (error) throw error;
    },

    async listMyOrganizations() {
      const { data: sessionData, error: sessionError } = await client.auth.getSession();
      if (sessionError) throw sessionError;
      const userId = sessionData.session?.user?.id;
      if (!userId) throw new Error('An authenticated session is required.');

      const { data, error } = await client
        .from('organization_members')
        .select('organization_id, status, organizations(id, name)')
        .eq('user_id', userId)
        .eq('status', 'active');
      if (error) throw error;
      return data ?? [];
    }
  });
}
