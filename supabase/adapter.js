/**
 * Agenda-Reuniones Supabase data adapter.
 * Isolated from the live app until migration and role tests are complete.
 * PostgreSQL RLS remains the authorization boundary.
 */
export function createAgendaSyncAdapter({ client, organizationId }) {
  if (!client || typeof client.from !== 'function' || typeof client.channel !== 'function') throw new TypeError('A configured Supabase client is required.');
  if (typeof organizationId !== 'string' || !organizationId.trim()) throw new TypeError('A valid organizationId is required.');
  const orgId = organizationId.trim();
  function requireText(value, name) { if (typeof value !== 'string' || !value.trim()) throw new TypeError(name + ' must be a non-empty string.'); return value.trim(); }
  function requireVersion(value) { if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('expectedVersion must be a positive safe integer.'); return value; }
  function requireData(data) { if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new TypeError('data must be a JSON object.'); }
  async function unwrap(query) { const { data, error } = await query; if (error) throw error; return data; }
  function recordPayload(moduleKey, recordKey, data) { requireData(data); return { organization_id: orgId, module_key: requireText(moduleKey,'moduleKey'), record_key: requireText(recordKey,'recordKey'), data }; }
  return Object.freeze({
    async pullModule(moduleKey, { since = null, limit = 500 } = {}) {
      const key = requireText(moduleKey,'moduleKey');
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('limit must be between 1 and 1000.');
      let q=client.from('app_records').select('id, organization_id, module_key, record_key, data, version, created_at, updated_at, deleted_at', { count: 'exact' }).eq('organization_id',orgId).eq('module_key',key).is('deleted_at', null).order('updated_at',{ascending:true}).limit(limit);
      if(since) q=q.gt('updated_at',since);
      const { data, error, count } = await q;
      if (error) throw error;
      if (Number.isInteger(count) && count > limit) throw new RangeError('El módulo contiene más de ' + limit + ' registros; la vista previa se detuvo para evitar una sincronización incompleta.');
      return data;
    },
    async pullTombstones(moduleKey, { limit = 500 } = {}) {
      const key = requireText(moduleKey,'moduleKey');
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('limit must be between 1 and 1000.');
      const { data, error, count } = await client.from('app_records').select('id, organization_id, module_key, record_key, version, updated_at, deleted_at', { count: 'exact' }).eq('organization_id',orgId).eq('module_key',key).not('deleted_at','is',null).order('updated_at',{ascending:true}).limit(limit);
      if (error) throw error;
      if (Number.isInteger(count) && count > limit) throw new RangeError('El módulo contiene más de ' + limit + ' eliminaciones; la reconciliación se detuvo para evitar aplicar una vista incompleta.');
      return data;
    },
    async pullChanges({ afterId=0, limit=500 }={}) {
      if(!Number.isSafeInteger(afterId)||afterId<0) throw new RangeError('afterId must be a non-negative safe integer.');
      if(!Number.isInteger(limit)||limit<1||limit>1000) throw new RangeError('limit must be between 1 and 1000.');
      return unwrap(client.from('sync_changes').select('id, organization_id, module_key, record_key, operation, record_version, changed_at').eq('organization_id',orgId).gt('id',afterId).order('id',{ascending:true}).limit(limit));
    },
    async createRecord(moduleKey,recordKey,data) {
      return unwrap(client.from('app_records').insert(recordPayload(moduleKey,recordKey,data)).select('id, organization_id, module_key, record_key, data, version, updated_at, deleted_at').single());
    },
    async updateRecord(moduleKey,recordKey,data,expectedVersion) {
      const p=recordPayload(moduleKey,recordKey,data), v=requireVersion(expectedVersion);
      const rows=await unwrap(client.from('app_records').update({data:p.data}).eq('organization_id',orgId).eq('module_key',p.module_key).eq('record_key',p.record_key).eq('version',v).is('deleted_at', null).select('id, organization_id, module_key, record_key, data, version, updated_at, deleted_at'));
      if(!Array.isArray(rows)) throw new TypeError('Unexpected update response.');
      return rows[0]||null;
    },
    async removeRecord(moduleKey,recordKey,expectedVersion) {
      const key = requireText(moduleKey,'moduleKey');
      const id = requireText(recordKey,'recordKey');
      const v = requireVersion(expectedVersion);
      const rows = await unwrap(client.from('app_records')
        .update({ deleted_at: new Date().toISOString() })
        .eq('organization_id',orgId)
        .eq('module_key',key)
        .eq('record_key',id)
        .eq('version',v)
        .is('deleted_at', null)
        .select('id, organization_id, module_key, record_key, version, updated_at, deleted_at'));
      if (!Array.isArray(rows)) throw new TypeError('Unexpected tombstone response.');
      const changed = rows[0];
      if (!changed) return null;
      if (!changed.deleted_at || changed.record_key !== id ||
          changed.module_key !== key || changed.organization_id !== orgId ||
          !Number.isSafeInteger(changed.version) || changed.version <= v) {
        throw new Error('La nube no confirmó una lápida de eliminación con una versión nueva para ' + key + '/' + id + '.');
      }
      const tombstones = await this.pullTombstones(key, { limit: 1000 });
      const verified = (tombstones || []).find((row) =>
        String(row.record_key) === id && row.deleted_at &&
        Number.isSafeInteger(row.version) && row.version === changed.version
      );
      if (!verified) {
        throw new Error('La eliminación no apareció al volver a consultar las eliminaciones de la nube: ' + key + '/' + id + '.');
      }
      return verified;
    },
    subscribeModule(moduleKey,onChange,channelName) {
      const key=requireText(moduleKey,'moduleKey');
      if(typeof onChange!=='function') throw new TypeError('onChange must be a function.');
      return client.channel(requireText(channelName,'channelName')).on('postgres_changes',{event:'INSERT',schema:'public',table:'sync_changes',filter:'organization_id=eq.'+orgId},payload=>{if(payload?.new?.module_key===key) onChange(payload);}).subscribe();
    },
    async unsubscribe(subscription) { if(subscription) await client.removeChannel(subscription); }
  });
}
