/* Narrow bridge to the existing Agenda-Reuniones storage functions. */
(() => {
  if (!Array.isArray(events) || typeof save !== 'function') {
    console.error('Agenda sync bridge could not find the existing event store.');
    return;
  }
  window.agendaSyncBridge = Object.freeze({
    readEvents() { return events.map((event) => structuredClone(event)); },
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
