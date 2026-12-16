/**
 * Isolated three-way sync wiring for Mi Organizador.
 *
 * This module is not imported by the live app entry point yet. It composes the
 * already-tested reconciliation, baseline, and record-scoped local adapters
 * behind a separate opt-in factory so the current append-only sync stays intact.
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
  indexedDB = globalThis.indexedDB,
  baselineStore: suppliedBaselineStore = null,
  tombstonesEnabled = false
}) {
  if (!tombstonesEnabled) {
    throw new Error('Mi Organizador update/delete sync remains disabled until tombstone migration verification.');
  }
  const baselineStore = suppliedBaselineStore || createSyncBaselineStore({
    storage: createIndexedDbSyncBaselineStorage({ indexedDB })
  });
  const local = createLocalRecordAdapters({ bridge });
  return createThreeWaySync({
    adapter,
    moduleKeys: ['mi_organizer'],
    baselineStore,
    organizationId,
    readLocal: local.readLocal,
    writeLocalRecord: local.writeLocalRecord,
    removeLocalRecord: local.removeLocalRecord,
    backupLocal: local.backupLocal,
    tombstonesEnabled: true
  });
}
