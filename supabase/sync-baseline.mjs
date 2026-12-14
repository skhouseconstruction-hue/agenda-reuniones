/**
 * Persistent per-device synchronization baseline.
 *
 * The baseline is the last common state verified on this device. It is never
 * advanced merely because a plan was calculated: callers must provide an
 * explicit verification receipt after remote writes and local writes have
 * both been read back successfully.
 */
function text(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(name + ' must be a non-empty string.');
  return value.trim();
}
function clone(value) {
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : JSON.parse(JSON.stringify(value));
}
function keyFor(organizationId, moduleKey) {
  return text(organizationId, 'organizationId') + ':' + text(moduleKey, 'moduleKey');
}
function validateRecords(records) {
  if (!Array.isArray(records)) throw new TypeError('records must be an array.');
  const ids = new Set();
  for (const row of records) {
    if (!row || row.id === undefined || row.id === null || !String(row.id).trim()) {
      throw new TypeError('A baseline record is missing its id.');
    }
    const id = String(row.id);
    if (ids.has(id)) throw new TypeError('Duplicate baseline id: ' + id);
    ids.add(id);
  }
  return records;
}

export function createSyncBaselineStore({ storage }) {
  if (!storage || typeof storage.get !== 'function' ||
      typeof storage.compareAndPut !== 'function') {
    throw new TypeError('A baseline storage adapter with get and atomic compareAndPut is required.');
  }
  return Object.freeze({
    async load(organizationId, moduleKey) {
      const key = keyFor(organizationId, moduleKey);
      const entry = await storage.get(key);
      if (!entry) return null;
      if (entry.key !== key || !Array.isArray(entry.records) || !Number.isSafeInteger(entry.revision) || entry.revision < 1) {
        throw new Error('The saved synchronization baseline is invalid; it was not used.');
      }
      validateRecords(entry.records);
      return clone(entry);
    },
    async commitVerifiedSnapshot({ organizationId, moduleKey, records, expectedRevision = 0, verification }) {
      const key = keyFor(organizationId, moduleKey);
      validateRecords(records);
      if (!verification || verification.verified !== true ||
          verification.remoteReadBack !== true || verification.localReadBack !== true) {
        throw new Error('The baseline cannot advance without verified remote and local read-back.');
      }
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw new RangeError('expectedRevision must be a non-negative safe integer.');
      }
      const entry = {
        key, organizationId: text(organizationId, 'organizationId'),
        moduleKey: text(moduleKey, 'moduleKey'),
        revision: expectedRevision + 1, verifiedAt: new Date().toISOString(),
        records: clone(records)
      };
      const committed = await storage.compareAndPut(key, expectedRevision, entry);
      if (!committed) throw new Error('The synchronization baseline changed on this device; reload before committing.');
      const saved = await storage.get(key);
      if (!saved || saved.revision !== entry.revision ||
          JSON.stringify(saved.records) !== JSON.stringify(entry.records)) {
        throw new Error('The saved synchronization baseline could not be verified.');
      }
      return clone(saved);
    }
  });
}

/** Browser IndexedDB storage; separate DB so existing application stores are untouched. */
export function createIndexedDbSyncBaselineStorage({ indexedDB = globalThis.indexedDB } = {}) {
  if (!indexedDB || typeof indexedDB.open !== 'function') throw new Error('IndexedDB is unavailable.');
  const dbName = 'mi_agenda_sync_baseline_v1';
  function open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('baselines')) request.result.createObjectStore('baselines');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open sync baseline storage.'));
    });
  }
  async function run(mode, operation) {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('baselines', mode);
        const store = tx.objectStore('baselines');
        let result;
        try { result = operation(store); }
        catch (error) { reject(error); return; }
        if (result && typeof result === 'object' && 'onsuccess' in result) {
          result.onsuccess = () => { /* transaction completion is authoritative */ };
          result.onerror = () => reject(result.error || new Error('Baseline request failed.'));
        }
        tx.oncomplete = () => resolve(result?.result);
        tx.onerror = () => reject(tx.error || new Error('Baseline transaction failed.'));
        tx.onabort = () => reject(tx.error || new Error('Baseline transaction was aborted.'));
      });
    } finally { db.close(); }
  }
  function compareAndPut(key, expectedRevision, value) {
    return open().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction('baselines', 'readwrite');
      const store = tx.objectStore('baselines');
      let matched = false;
      const request = store.get(key);
      request.onsuccess = () => {
        const revision = request.result?.revision || 0;
        if (revision !== expectedRevision) return;
        matched = true;
        store.put(value, key);
      };
      request.onerror = () => reject(request.error || new Error('Could not read baseline revision.'));
      tx.oncomplete = () => resolve(matched);
      tx.onerror = () => reject(tx.error || new Error('Baseline compare-and-put failed.'));
      tx.onabort = () => reject(tx.error || new Error('Baseline compare-and-put was aborted.'));
    }).finally(() => db.close()));
  }
  return Object.freeze({
    get(key) { return run('readonly', (store) => store.get(key)); },
    compareAndPut
  });
}
