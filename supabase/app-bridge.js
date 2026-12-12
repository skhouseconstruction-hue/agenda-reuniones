/* Narrow bridge to the existing Agenda-Reuniones storage functions. */
const CLOUD_SYNC_BACKUP_KEY = 'mi_agenda_cloud_sync_prechange_backup_v1';
(() => {
  if (!Array.isArray(events) || typeof save !== 'function') {
    console.error('Agenda sync bridge could not find the existing event store.');
    return;
  }
  window.agendaSyncBridge = Object.freeze({
    readEvents() { return events.map((event) => structuredClone(event)); },
    backupEvents() {
      const snapshot = JSON.stringify({ savedAt: new Date().toISOString(), events });
      try {
        localStorage.setItem(CLOUD_SYNC_BACKUP_KEY, snapshot);
        if (localStorage.getItem(CLOUD_SYNC_BACKUP_KEY) !== snapshot) {
          throw new Error('No se pudo verificar la copia de seguridad.');
        }
        return CLOUD_SYNC_BACKUP_KEY;
      } catch (error) {
        throw new Error('No se pudo crear una copia de seguridad local; no se aplicaron cambios. ' + String(error?.message || error));
      }
    },
    replaceEvents(nextEvents) {
      if (!Array.isArray(nextEvents)) throw new TypeError('Events must be an array.');
      const previous = events;
      events = nextEvents.map((event) => structuredClone(event));
      if (!save()) { events = previous; throw new Error('No se pudieron guardar los cambios locales.'); }
      if (typeof renderAgenda === 'function') renderAgenda();
      if (typeof renderUpcoming === 'function') renderUpcoming();
      return true;
    }
  });
})();
