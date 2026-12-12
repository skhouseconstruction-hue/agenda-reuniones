/**
 * Pure mapper for the existing combined local events array.
 *
 * It classifies records without mutating, rewriting, or persisting them.
 * Only the exact existing Próxima visita event type is routed to next_visit;
 * every other event remains in agenda. IDs are preserved as-is.
 */
const NEXT_VISIT_TYPE = 'Próxima visita';

export function partitionAgendaEvents(events) {
  if (!Array.isArray(events)) {
    throw new TypeError('The local events value must be an array.');
  }

  const seen = new Set();
  const agenda = [];
  const nextVisit = [];

  for (const event of events) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      throw new TypeError('Every event must be an object.');
    }
    if (event.id === undefined || event.id === null || String(event.id).trim() === '') {
      throw new TypeError('Every event must have a non-empty id.');
    }
    const id = String(event.id);
    if (seen.has(id)) {
      throw new TypeError('Duplicate event id: ' + id);
    }
    seen.add(id);

    if (event.type === NEXT_VISIT_TYPE) nextVisit.push(event);
    else agenda.push(event);
  }

  return Object.freeze({
    agenda: Object.freeze(agenda),
    next_visit: Object.freeze(nextVisit)
  });
}

export function combineAgendaEvents({ agenda, next_visit: nextVisit }) {
  if (!Array.isArray(agenda) || !Array.isArray(nextVisit)) {
    throw new TypeError('Both agenda and next_visit must be arrays.');
  }

  const combined = [...agenda, ...nextVisit];
  const seen = new Set();
  for (const event of combined) {
    if (!event || typeof event !== 'object' || Array.isArray(event) ||
        event.id === undefined || event.id === null || String(event.id).trim() === '') {
      throw new TypeError('Every event must be an object with a non-empty id.');
    }
    const id = String(event.id);
    if (seen.has(id)) throw new TypeError('Duplicate event id across modules: ' + id);
    seen.add(id);
  }
  return combined;
}
