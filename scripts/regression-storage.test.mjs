import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function extractBetween(start, end) {
  const a = html.indexOf(start);
  const b = html.indexOf(end, a);
  assert.notEqual(a, -1, 'No se encontró ' + start);
  assert.notEqual(b, -1, 'No se encontró el límite ' + end);
  return html.slice(a, b).trim();
}
const readJSONSource = extractBetween('function readJSON(', '\n\nlet serviceProfile');
const saveSource = extractBetween('function save(){', '\nlet pastoreoFormCount');

function makeStorage(seed = {}, shouldFail = () => false) {
  const values = new Map(Object.entries(seed));
  return {
    values,
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) {
      if (shouldFail(key, String(value))) {
        const error = new Error('QuotaExceededError');
        error.name = 'QuotaExceededError';
        throw error;
      }
      values.set(key, String(value));
    },
    removeItem(key) { values.delete(key); }
  };
}
function runReadJSON(storage, source = readJSONSource) {
  const context = { localStorage: storage };
  vm.runInNewContext(source + '\nthis.readJSON = readJSON;', context);
  return context.readJSON;
}
function runSave(storage, events, alertFn = () => {}) {
  const context = {
    localStorage: storage, events, KEY: 'agenda', BACKUP_KEY: 'agenda_backup',
    console: { warn() {}, error() {} }, alert: alertFn
  };
  vm.runInNewContext(saveSource + '\nthis.save = save;', context);
  return context.save();
}

test('lee primero los datos principales válidos', () => {
  const storage = makeStorage({ agenda: '[{"id":"principal"}]', agenda_backup: '[{"id":"respaldo"}]' });
  const result = runReadJSON(storage)('agenda', [], Array.isArray, 'agenda_backup');
  assert.equal(result[0].id, 'principal');
});
test('recupera desde el respaldo si el dato principal está dañado', () => {
  const storage = makeStorage({ agenda: '{json roto', agenda_backup: '[{"id":"recuperado"}]' });
  const result = runReadJSON(storage)('agenda', [], Array.isArray, 'agenda_backup');
  assert.equal(result[0].id, 'recuperado');
  assert.equal(storage.getItem('agenda'), '[{"id":"recuperado"}]');
});
test('rechaza datos principales que no cumplen el validador y usa el respaldo válido', () => {
  const storage = makeStorage({ agenda: '{"incorrecto":true}', agenda_backup: '[{"id":"valido"}]' });
  const result = runReadJSON(storage)('agenda', [], Array.isArray, 'agenda_backup');
  assert.equal(result[0].id, 'valido');
});
test('usa el valor predeterminado cuando no hay datos recuperables', () => {
  const storage = makeStorage({ agenda: 'no-json', agenda_backup: 'tampoco-json' });
  const fallback = [{ id: 'vacio' }];
  assert.deepEqual(runReadJSON(storage)('agenda', fallback, Array.isArray, 'agenda_backup'), fallback);
});
test('guarda los datos principales y su respaldo cuando hay espacio', () => {
  const storage = makeStorage();
  const records = [{ id: 'prueba-1' }];
  assert.equal(runSave(storage, records), true);
  assert.equal(storage.getItem('agenda'), JSON.stringify(records));
  assert.equal(storage.getItem('agenda_backup'), JSON.stringify(records));
});
test('conserva el guardado principal si no cabe la copia de respaldo', () => {
  const storage = makeStorage({}, key => key === 'agenda_backup');
  const records = [{ id: 'prueba-2' }];
  assert.equal(runSave(storage, records), true);
  assert.equal(storage.getItem('agenda'), JSON.stringify(records));
  assert.equal(storage.getItem('agenda_backup'), null);
});
test('libera el respaldo anterior y reintenta si falla el primer guardado principal', () => {
  let failedPrimaryWrite = false;
  const storage = makeStorage({ agenda_backup: 'respaldo-anterior' }, key => {
    if (key === 'agenda' && !failedPrimaryWrite) { failedPrimaryWrite = true; return true; }
    return false;
  });
  const records = [{ id: 'prueba-3' }];
  assert.equal(runSave(storage, records), true);
  assert.equal(storage.getItem('agenda'), JSON.stringify(records));
});
test('informa claramente cuando no puede guardar ni después de liberar espacio', () => {
  const storage = makeStorage({ agenda_backup: 'respaldo-anterior' }, key => key === 'agenda');
  let alertMessage = '';
  assert.equal(runSave(storage, [{ id: 'prueba-4' }], message => { alertMessage = message; }), false);
  assert.match(alertMessage, /almacenamiento está lleno/i);
});
