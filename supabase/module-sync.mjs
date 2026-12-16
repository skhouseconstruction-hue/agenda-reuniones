/** 
 * Conservative synchronization coordinator for approved shared modules.
 *
 * This module deliberately does not start itself, touch browser storage, or
 * subscribe until the caller explicitly asks. It never overwrites or deletes
 * either side. Existing local records are inserted remotely only after an
 * explicit publishLocalOnly() call and only when no conflicts exist.
 */
function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ':' + canonicalJson(value[key])
    ).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function createSafeModuleSync({ adapter, moduleKeys, readLocal, writeLocal }) {
  if (!adapter || typeof adapter.pullModule !== 'function' ||
      typeof adapter.createRecord !== 'function') {
    throw new TypeError('A configured sync adapter is required.');
  }
  if (!Array.isArray(moduleKeys) || !moduleKeys.length ||
      moduleKeys.some((key) => typeof key !== 'string' || !key.trim())) {
    throw new TypeError('At least one valid module key is required.');
  }
  if (typeof readLocal !== 'function' || typeof writeLocal !== 'function') {
    throw new TypeError('Local read and write functions are required.');
  }
  const keys = [...new Set(moduleKeys.map((key) => key.trim()))];

  function indexRecords(records, side, moduleKey) {
    if (!Array.isArray(records)) throw new TypeError(side + ' records must be an array.');
    const result = new Map();
    for (const record of records) {
      if (!record || record.id === undefined || record.id === null) {
        throw new TypeError(moduleKey + ' contains a record without an id.');
      }
      const id = String(record.id);
      if (!id.trim() || result.has(id)) {
        throw new TypeError(moduleKey + ' contains an empty or duplicate id: ' + id);
      }
      result.set(id, record);
    }
    return result;
  }

  async function preview() {
    const modules = [];
    for (const moduleKey of keys) {
      const [localRecords, cloudRecords] = await Promise.all([
        readLocal(moduleKey),
        adapter.pullModule(moduleKey, { limit: 1000 })
      ]);
      const local = indexRecords(localRecords, 'Local', moduleKey);
      const cloud = new Map((cloudRecords || []).map((row) => [String(row.record_key), row]));
      const localOnly = [], cloudOnly = [], cloudUpdates = [], conflicts = [], identical = [];
      for (const [id, record] of local) {
        const remote = cloud.get(id);
        if (!remote) {
          // Ignore empty organizer drafts; they are editable placeholders, not publishable records.
          if (moduleKey !== 'mi_organizer' || String(record.task || '').trim()) localOnly.push({ id, data: record });
        }
        else if (canonicalJson(record) === canonicalJson(remote.data)) identical.push(id);
        else if (moduleKey === 'mi_organizer') {
          const merged = { ...remote.data };
          let safe = true;
          for (const field of new Set([...Object.keys(record), ...Object.keys(remote.data)])) {
            const localValue = record[field];
            const cloudValue = remote.data[field];
            const localBlank = localValue === null || localValue === undefined ||
              (typeof localValue === 'string' && !localValue.trim());
            const cloudBlank = cloudValue === null || cloudValue === undefined ||
              (typeof cloudValue === 'string' && !cloudValue.trim());
            if (!localBlank && !cloudBlank && canonicalJson(localValue) !== canonicalJson(cloudValue)) {
              safe = false;
              break;
            }
            if (!cloudBlank) merged[field] = cloudValue;
            else if (!localBlank) merged[field] = localValue;
          }
          if (safe) {
            if (canonicalJson(record) === canonicalJson(merged)) identical.push(id);
            else cloudUpdates.push({ id, data: merged, version: remote.version });
          } else conflicts.push({ id, local: record, cloud: remote.data, version: remote.version });
        } else conflicts.push({ id, local: record, cloud: remote.data, version: remote.version });
      }
      for (const [id, row] of cloud) {
        if (!local.has(id)) cloudOnly.push({ id, data: row.data, version: row.version });
      }
      modules.push({ moduleKey, localOnly, cloudOnly, cloudUpdates, conflicts, identical });
    }
    return {
      modules,
      safeToPublish: modules.every((item) => item.conflicts.length === 0),
      totals: modules.reduce((total, item) => ({
        localOnly: total.localOnly + item.localOnly.length,
        cloudOnly: total.cloudOnly + item.cloudOnly.length,
        cloudUpdates: total.cloudUpdates + item.cloudUpdates.length,
        conflicts: total.conflicts + item.conflicts.length,
        identical: total.identical + item.identical.length
      }), { localOnly: 0, cloudOnly: 0, cloudUpdates: 0, conflicts: 0, identical: 0 })
    };
  }

  async function publishLocalOnly() {
    const report = await preview();
    if (!report.safeToPublish) {
      throw new Error('Publicación detenida: existen conflictos que requieren revisión manual.');
    }
    const published = [];
    for (const item of report.modules) {
      for (const record of item.localOnly) {
        await adapter.createRecord(item.moduleKey, record.id, record.data);
        published.push({ moduleKey: item.moduleKey, id: record.id });
      }
    }
    return { published, count: published.length };
  }

  async function applyCloudOnly() {
    const report = await preview();
    if (report.totals.conflicts) {
      throw new Error('Descarga detenida: existen conflictos que requieren revisión manual.');
    }
    const applied = [];
    for (const item of report.modules) {
      const localRecords = await readLocal(item.moduleKey);
      const local = indexRecords(localRecords, 'Local', item.moduleKey);
      const next = localRecords.slice();
      for (const update of (item.cloudUpdates || [])) {
        const index = next.findIndex((row) => String(row.id) === update.id);
        if (index >= 0) next[index] = update.data;
        applied.push({ moduleKey: item.moduleKey, id: update.id, updated: true });
      }
      for (const record of item.cloudOnly) {
        if (!local.has(record.id)) {
          next.push(record.data);
          applied.push({ moduleKey: item.moduleKey, id: record.id });
        }
      }
      if (item.cloudOnly.length || (item.cloudUpdates || []).length) await writeLocal(item.moduleKey, next);
    }
    return { applied, count: applied.length };
  }

  return Object.freeze({ preview, publishLocalOnly, applyCloudOnly });
}
