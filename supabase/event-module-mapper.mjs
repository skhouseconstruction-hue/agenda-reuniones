/**
 * Pure mapper for the existing combined local events array.
 *
 * It classifies records without mutating, rewriting, or persisting them.
 * Only the exact existing Próxima visita event type is routed to next_visit;
 * every other event remains in agenda. IDs are preserved as-is.
 */
const NEXT_VISIT_TYPE = 'Próxima visita';

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ':' + canonicalJson(value[key])
    ).join(',') + '}';
  }
  return JSON.stringify(value);
}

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

/**
 * Adds cloud-only records without reordering or rewriting existing local events.
 * Existing IDs must remain present and semantically identical as JSON data.
 */
export function appendModuleRecordsPreservingOrder(events, moduleKey, records) {
  if (moduleKey !== 'agenda' && moduleKey !== 'next_visit') {
    throw new TypeError('Unsupported shared module: ' + moduleKey);
  }
  if (!Array.isArray(records)) throw new TypeError('Module records must be an array.');
  const partition = partitionAgendaEvents(events);
  const current = partition[moduleKey];
  const currentById = new Map(current.map((record) => [String(record.id), record]));
  const incomingById = new Map();
  for (const record of records) {
    if (!record || typeof record !== 'object' || Array.isArray(record) ||
        record.id === undefined || record.id === null || String(record.id).trim() === '') {
      throw new TypeError('Every module record must have a non-empty id.');
    }
    const id = String(record.id);
    if (moduleKey === 'next_visit' && record.type !== NEXT_VISIT_TYPE) {
      throw new TypeError('A next_visit record must use the Próxima visita event type: ' + id);
    }
    if (moduleKey === 'agenda' && record.type === NEXT_VISIT_TYPE) {
      throw new TypeError('A Próxima visita record cannot be stored in agenda: ' + id);
    }
    if (incomingById.has(id)) throw new TypeError('Duplicate module record id: ' + id);
    incomingById.set(id, record);
    const existing = currentById.get(id);
    if (existing && canonicalJson(existing) !== canonicalJson(record)) {
      throw new Error('Existing local record would be overwritten: ' + id);
    }
  }
  for (const id of currentById.keys()) {
    if (!incomingById.has(id)) throw new Error('Existing local record would be removed: ' + id);
  }
  const additions = records.filter((record) => !currentById.has(String(record.id)));
  return [...events, ...additions];
}
