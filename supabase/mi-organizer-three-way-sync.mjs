/**
 * Record-scoped three-way synchronization for one explicitly selected
 * Mi Organizador test record. No other organizer record is ever read or written.
 */
import { createThreeWaySync } from './three-way-sync.mjs';
import {
  createIndexedDbSyncBaselineStorage,
  createSyncBaselineStore
} from './sync-baseline.mjs';
import { createLocalRecordAdapters } from './local-record-adapters.mjs';

export function createMiOrganizerThreeWaySync({
  adapter,
  organizationId,
  bridge,
  recordId,
  indexedDB = globalThis.indexedDB,
  baselineStore: suppliedBaselineStore = null,
  tombstonesEnabled = false
}) {
  if (!tombstonesEnabled) {
    throw new Error('Mi Organizador update/delete sync remains disabled until tombstone verification.');
  }
  if (typeof recordId !== 'string' || !recordId.trim()) {
    throw new TypeError('An explicit Mi Organizador test record id is required.');
  }
  const scopedId = recordId.trim();
  const baselineStore = suppliedBaselineStore || createSyncBaselineStore({
    storage: createIndexedDbSyncBaselineStorage({ indexedDB })
  });
  const local = createLocalRecordAdapters({ bridge });
  const assertScoped = (id) => {
    if (String(id) !== scopedId) throw new Error('La prueba solo puede modificar el registro de prueba seleccionado.');
  };
  const scopedAdapter = {
    pullModule: async (moduleKey, options) =>
      (await adapter.pullModule(moduleKey, options)).filter((row) => String(row.record_key) === scopedId),
    pullTombstones: async (moduleKey, options) =>
      (await adapter.pullTombstones(moduleKey, options)).filter((row) => String(row.record_key ?? row.id) === scopedId),
    createRecord: async (moduleKey, id, data) => { assertScoped(id); return adapter.createRecord(moduleKey, id, data); },
    updateRecord: async (moduleKey, id, data, version) => { assertScoped(id); return adapter.updateRecord(moduleKey, id, data, version); },
    removeRecord: async (moduleKey, id, version) => { assertScoped(id); return adapter.removeRecord(moduleKey, id, version); }
  };
  return createThreeWaySync({
    adapter: scopedAdapter,
    moduleKeys: ['mi_organizer'],
    baselineStore,
    organizationId: organizationId + ':mi_organizer_test:' + scopedId,
    readLocal: async (moduleKey) => (await local.readLocal(moduleKey)).filter((row) => String(row.id) === scopedId),
    writeLocalRecord: async (moduleKey, id, record, options) => {
      assertScoped(id);
      return local.writeLocalRecord(moduleKey, id, record, options);
    },
    removeLocalRecord: async (moduleKey, id, options) => {
      assertScoped(id);
      return local.removeLocalRecord(moduleKey, id, options);
    },
    backupLocal: local.backupLocal,
    tombstonesEnabled: true
  });
}
