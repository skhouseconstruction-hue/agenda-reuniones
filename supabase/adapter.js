/**
 * Agenda-Reuniones Supabase data adapter.
 *
 * This module is intentionally isolated and is NOT imported by index.html.
 * Supply an already-authenticated Supabase JS client created with the public
 * publishable/anon key. PostgreSQL RLS remains the authorization boundary.
 */
export function createAgendaSyncAdapter({ client, organizationId }) {
  if (!client || typeof client.from !== 'function' || typeof client.channel !== 'function') {
    throw new TypeError('A configured Supabase client is required.');
  }
  if (typeof organizationId !== 'string' || !organizationId.trim()) {
    throw new TypeError('A valid organizationId is required.');
  }

  const orgId = organizationId.trim();

  function requireText(value, name) {
    if (typeof value !== 'string' || !value.trim()) {
      throw new TypeError(name + ' must be a non-empty string.');
    }
    return value.trim();
  }

  function requireData(data) {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      throw new TypeError('data must be a JSON object.');
    }
  }

  async function unwrap(query) {
    const { data, error } = await query;
    if (error) throw error;
    return data;
  }

  function recordPayload(moduleKey, recordKey, data) {
    const key = requireText(moduleKey, 'moduleKey');
    const record = requireText(recordKey, 'recordKey');
    requireData(data);
    return {
      organization_id: orgId,
      module_key: key,
      record_key: record,
      data
    };
  }

  return Object.freeze({
    async pullModule(moduleKey, { since = null, limit = 500 } = {}) {
      const key = requireText(moduleKey, 'moduleKey');
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
        throw new RangeError('limit must be an integer between 1 and 1000.');
      }
      let query = client.from('app_records')
        .select('id, organization_id, module_key, record_key, data, version, created_at, updated_at', { count: 'exact' })
        .eq('organization_id', orgId)
        .eq('module_key', key)
        .order('updated_at', { ascending: true })
        .limit(limit);
      if (since) query = query.gt('updated_at', since);
      const { data, error, count } = await query;
      if (error) throw error;
      if (Number.isInteger(count) && count > limit) {
        throw new RangeError('El módulo contiene más de ' + limit + ' registros; la vista previa se detuvo para evitar una sincronización incompleta.');
      }
      return data;
    },

    async pullChanges({ afterId = 0, limit = 500 } = {}) {
      if (!Number.isSafeInteger(afterId) || afterId < 0) {
        throw new RangeError('afterId must be a non-negative safe integer.');
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
        throw new RangeError('limit must be an integer between 1 and 1000.');
      }
      return unwrap(client.from('sync_changes')
        .select('id, organization_id, module_key, record_key, operation, record_version, changed_at')
        .eq('organization_id', orgId)
        .gt('id', afterId)
        .order('id', { ascending: true })
        .limit(limit));
    },

    // INSERT only: requires can_create, never silently falls back to UPDATE.
    async createRecord(moduleKey, recordKey, data) {
      const payload = recordPayload(moduleKey, recordKey, data);
      return unwrap(client.from('app_records')
        .insert(payload)
        .select('id, organization_id, module_key, record_key, data, version, updated_at')
        .single());
    },

    // UPDATE only: requires can_update and cannot create a missing record.
    async updateRecord(moduleKey, recordKey, data) {
      const payload = recordPayload(moduleKey, recordKey, data);
      const { organization_id, module_key, record_key, data: recordData } = payload;
      return unwrap(client.from('app_records')
        .update({ data: recordData })
        .eq('organization_id', organization_id)
        .eq('module_key', module_key)
        .eq('record_key', record_key)
        .select('id, organization_id, module_key, record_key, data, version, updated_at')
        .single());
    },

    async removeRecord(moduleKey, recordKey) {
      const key = requireText(moduleKey, 'moduleKey');
      const record = requireText(recordKey, 'recordKey');
      return unwrap(client.from('app_records')
        .delete()
        .eq('organization_id', orgId)
        .eq('module_key', key)
        .eq('record_key', record)
        .select('id'));
    },

    subscribeModule(moduleKey, onChange, channelName) {
      const key = requireText(moduleKey, 'moduleKey');
      if (typeof onChange !== 'function') throw new TypeError('onChange must be a function.');
      const channel = requireText(channelName, 'channelName');
      // Subscribe to the append-only change log, not app_records.
      // DELETE payloads from app_records may contain only the primary key,
      // which is insufficient to identify the affected module. sync_changes
      // carries organization, module, record key, and operation for all writes.
      return client.channel(channel)
        .on('postgres_changes', {
          event: 'INSERT',
          schema: 'public',
          table: 'sync_changes',
          filter: 'organization_id=eq.' + orgId
        }, (payload) => {
          const change = payload.new;
          if (change && change.module_key === key) onChange(payload);
        })
        .subscribe();
    },

    async unsubscribe(subscription) {
      if (subscription) await client.removeChannel(subscription);
    }
  });
}
