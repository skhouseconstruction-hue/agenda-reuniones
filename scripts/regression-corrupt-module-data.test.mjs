import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const literature = readFileSync(new URL('../literatura.js', import.meta.url), 'utf8');

function between(source, start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a);
  assert.notEqual(a, -1, 'No se encontró ' + start);
  assert.notEqual(b, -1, 'No se encontró el límite ' + end);
  return source.slice(a, b).trim();
}
function makeStorage(key, raw) {
  const values = new Map([[key, raw]]);
  return {
    getItem(name) { return values.has(name) ? values.get(name) : null; },
    setItem(name, value) { values.set(name, String(value)); },
    raw(name) { return values.get(name); }
  };
}
function runGuardedSave(source, start, end, key, raw) {
  const storage = makeStorage(key, raw);
  const body = between(source, start, end);
  const context = {
    rows: [], rowsLoadError: new Error('JSON dañado'),
    localStorage: storage, $: () => null
  };
  vm.runInNewContext(body + '\nthis.runSave = typeof save === 'function' ? save : persist;', context);
  const result = context.runSave();
  return { result, stored: storage.raw(key) };
}

test('Mi Organizador bloquea el guardado cuando la carga detectó datos ilegibles', () => {
  const result = runGuardedSave(
    html,
    'function persist(){',
    '\n let dbPromise=null;',
    'miAgendaOrganizerRows_v1',
    '{JSON dañado original'
  );
  assert.equal(result.result, false);
  assert.equal(result.stored, '{JSON dañado original');
});

test('Literatura bloquea el guardado cuando la carga detectó datos ilegibles', () => {
  const result = runGuardedSave(
    literature,
    'function save(){',
    '\nfunction db(){',
    'miAgendaLiteraturaRows_v1',
    '{JSON dañado original'
  );
  assert.equal(result.result, false);
  assert.equal(result.stored, '{JSON dañado original');
});

test('Ambos módulos registran el error de carga y detienen el render antes de guardar', () => {
  assert.match(html, /let rows=\[\], rowsLoadError=null;/);
  assert.match(html, /catch\(e\)\{rowsLoadError=e;rows=\[\]\}/);
  assert.match(html, /if\(rowsLoadError\)\{body\.innerHTML=/);
  assert.match(literature, /let rows=\[\], selectedId=null,[^;]*rowsLoadError=null;/);
  assert.match(literature, /catch\(e\)\{rowsLoadError=e;rows=\[\]\}/);
  assert.match(literature, /if\(rowsLoadError\)\{body\.innerHTML=/);
});

test('Mi Organizador bloquea eventos de edición, adjuntos y eliminación si los datos requieren recuperación', () => {
  assert.match(html, /document\.addEventListener\('input',e=>\{const el=e\.target;if\(rowsLoadError\)/);
  assert.match(html, /document\.addEventListener\('change',async e=>\{const el=e\.target;if\(rowsLoadError\)return/);
  assert.match(html, /document\.addEventListener\('click',async e=>\{if\(rowsLoadError\)/);
});

test('Literatura mantiene bloqueados los cambios de campos y acciones destructivas ante datos ilegibles', () => {
  assert.match(literature, /function updateLitField\(el\)\{if\(rowsLoadError\)/);
  assert.match(literature, /document\.addEventListener\('click',async e=>\{if\(rowsLoadError\)return/);
  assert.match(literature, /document\.addEventListener\('pointerdown',e=>\{if\(rowsLoadError\)return/);
});
