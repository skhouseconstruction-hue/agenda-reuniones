/**
 * Record-scoped local mutations for the three-way sync coordinator.
 *
 * Agenda and Próxima visita share the application's original events array.
 * These adapters replace exactly one matching row in place, preserving the
 * order and all unrelated records. Mi Organizador uses its own bridge store.
 * No UI or automatic-sync entry point imports this module yet.
 */
const NEXT_VISIT_TYPE = 'Próxima visita';

function idOf(value) {
  if (value === undefined || value === null || !String(value).trim()) {
    throw new TypeError('A non-empty record id is required.');
  }
  return String(value);
}

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ':' + canonical(value[key])
    ).join(',') + '}';
  }
  return JSON.stringify(value);
}

function payload(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  const { id: _id, ...data } = row;
  return data;
}

function assertModuleRecord(moduleKey, row, id) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || idOf(row.id) !== id) {
    throw new TypeError(moduleKey + ' record payload must be an object with the requested id.');
  }
  if (moduleKey === 'next_visit' && row.type !== NEXT_VISIT_TYPE) {
    throw new Error('El registro no pertenece a Próxima visita: ' + id);
  }
  if (moduleKey === 'agenda' && row.type === NEXT_VISIT_TYPE) {
    throw new Error('El registro de Próxima visita no puede guardarse en Agenda: ' + id);
  }
}

function assertExpected(current, expectedBaseline, moduleKey, id) {
  if (!expectedBaseline || canonical(payload(current)) !== canonical(expectedBaseline.data)) {
    throw new Error(moduleKey + '/' + id + ': el registro local cambió desde la última sincronización; se canceló la modificación.');
  }
}

export function createLocalRecordAdapters({ bridge }) {
  if (!bridge || typeof bridge.readEvents !== 'function' ||
      typeof bridge.replaceEvents !== 'function' ||
      typeof bridge.readOrganizerRows !== 'function' ||
      typeof bridge.replaceOrganizerRows !== 'function' ||
      typeof bridge.backupEvents !== 'function') {
    throw new TypeError('The complete application sync bridge is required.');
  }

  function readRows(moduleKey) {
    if (moduleKey === 'mi_organizer') {
      const rows = bridge.readOrganizerRows();
      if (!Array.isArray(rows)) throw new TypeError('Mi Organizador returned an invalid record list.');
      return rows;
    }
    if (moduleKey !== 'agenda' && moduleKey !== 'next_visit') {
      throw new TypeError('Unsupported local sync module: ' + moduleKey);
    }
    const events = bridge.readEvents();
    if (!Array.isArray(events)) throw new TypeError('The application events store is invalid.');
    return events.filter((row) => moduleKey === 'next_visit'
      ? row?.type === NEXT_VISIT_TYPE
      : row?.type !== NEXT_VISIT_TYPE);
  }

  async function mutate(moduleKey, id, operation, record, expectedBaseline) {
    const key = idOf(id);
    const rows = readRows(moduleKey);
    const matches = rows.filter((row) => idOf(row?.id) === key);
    if (matches.length > 1) throw new Error(moduleKey + '/' + key + ': duplicate local ids; no change was made.');
    const current = matches[0];

    if (operation === 'create') {
      if (current) throw new Error(moduleKey + '/' + key + ': local record already exists.');
      assertModuleRecord(moduleKey, record, key);
    } else {
      if (!current) throw new Error(moduleKey + '/' + key + ': local record no longer exists.');
      assertExpected(current, expectedBaseline, moduleKey, key);
      if (operation === 'update') assertModuleRecord(moduleKey, record, key);
    }

    let next;
    if (moduleKey === 'mi_organizer') {
      next = operation === 'create' ? [...rows, structuredClone(record)]
        : operation === 'update' ? rows.map((row) => idOf(row.id) === key ? structuredClone(record) : row)
        : rows.filter((row) => idOf(row.id) !== key);
      await bridge.replaceOrganizerRows(next);
      const verified = readRows(moduleKey);
      const found = verified.find((row) => idOf(row.id) === key);
      if ((operation === 'delete' && found) ||
          (operation !== 'delete' && (!found || canonical(found) !== canonical(record)))) {
        throw new Error(moduleKey + '/' + key + ': local read-back verification failed.');
      }
      return true;
    }

    const events = bridge.readEvents();
    if (!Array.isArray(events)) throw new TypeError('The application events store is invalid.');
    if (operation === 'create') next = [...events, structuredClone(record)];
    else if (operation === 'update') next = events.map((row) =>
      idOf(row.id) === key ? structuredClone(record) : row);
    else next = events.filter((row) => idOf(row.id) !== key);

    await bridge.replaceEvents(next);
    const verified = bridge.readEvents();
    const found = verified.find((row) => idOf(row.id) === key);
    if ((operation === 'delete' && found) ||
        (operation !== 'delete' && (!found || canonical(found) !== canonical(record)))) {
      throw new Error(moduleKey + '/' + key + ': local read-back verification failed.');
    }
    return true;
  }

  return Object.freeze({
    readLocal: async (moduleKey) => readRows(moduleKey).map((row) => structuredClone(row)),
    writeLocalRecord: (moduleKey, id, record, options = {}) =>
      mutate(moduleKey, id, options.mode, record, options.expectedBaseline),
    removeLocalRecord: (moduleKey, id, options = {}) =>
      mutate(moduleKey, id, 'delete', null, options.expectedBaseline),
    backupLocal: async () => bridge.backupEvents()
  });
}
