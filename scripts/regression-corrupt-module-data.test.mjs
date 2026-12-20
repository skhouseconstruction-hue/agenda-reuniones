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
  vm.runInNewContext(body + '\nthis.runSave = typeof save === "function" ? save : persist;', context);
  const result = context.runSave();
  return { result, stored: storage.raw(key) };
}

test('Mi Organizador bloquea el guardado cuando la carga detectó datos ilegibles', () => {
  const result = runGuardedSave(
    html,
    'function persist(){if(rowsLoadError)',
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
  assert.match(literature, /function updateLitField\(el\)\{if\(rowsLoadError\|\|/);
  assert.match(literature, /document\.addEventListener\('click',async e=>\{if\(rowsLoadError\)return/);
  assert.doesNotMatch(literature, /addEventListener\('pointerdown',e=>\{[^}]*data-lit-delete/);
});

test('Mi Organizador conserva adjuntos si falla la persistencia de la eliminación', () => {
  assert.match(html, /const rowsBeforeDelete=rows;rows=rows\.filter\(r=>r\.id!==id\);if\(!persist\(\)\)\{rows=rowsBeforeDelete/);
  assert.doesNotMatch(html, /await fileDel\(id\);rows=rows\.filter/);
});
test('Literatura tiene una sola ruta de eliminación y conserva datos si falla el guardado', () => {
  assert.equal((literature.match(/data-lit-delete/g)||[]).length >= 1, true);
  assert.doesNotMatch(literature, /addEventListener\('pointerdown',e=>\{if\(rowsLoadError\)return;const del/);
  assert.doesNotMatch(literature, /addEventListener\('click',async e=>\{if\(rowsLoadError\)return;const del/);
  assert.match(literature, /const rowsBeforeDelete=rows;const previousSelectedId=selectedId;rows=rows\.filter/);
});
test('El guardado principal nunca elimina la copia de seguridad anterior', () => {
  const saveStart=html.indexOf('function save(){const data=JSON.stringify(events);');
  const saveEnd=html.indexOf('\nlet pastoreoFormCount=', saveStart);
  const saveBody=html.slice(saveStart,saveEnd);
  assert.doesNotMatch(saveBody, /localStorage\.removeItem\(BACKUP_KEY\)/);
  assert.match(saveBody, /localStorage\.setItem\(KEY,data\)/);
});
test('Próxima visita confirma los adjuntos antes de publicar el registro principal', () => {
  const start=html.indexOf('async function saveNextVisit(){');
  const end=html.indexOf('\nasync function ensureJsPDF()', start);
  const body=html.slice(start,end);
  assert.ok(body.indexOf('for(const slot of NV_MEDIA_SLOTS)') < body.indexOf('const idx=events.findIndex'));
  assert.ok(body.indexOf('if(attachmentErrors.length)') < body.indexOf('const idx=events.findIndex'));
  assert.match(body, /if\(!save\(\)\)\{events=eventsBeforeSave;return/);
});


test('Programas de Literatura no eliminan el archivo si falla el guardado de metadatos', () => {
  const start=literature.indexOf("document.addEventListener('click',async e=>{");
  const end=literature.indexOf("const main=$('appRedesignMain')", start);
  const body=literature.slice(start,end);
  assert.ok(start >= 0 && end > start);
  assert.ok(body.indexOf('if(!saveProgramas())') < body.indexOf('await fileDelete(id)'));
  assert.match(body, /programas=previousProgramas/);
});

test('Programas de Literatura limpian un archivo nuevo si no se pueden guardar sus metadatos', () => {
  const start=literature.indexOf("document.addEventListener('change',async e=>{");
  const end=literature.indexOf("document.addEventListener('click',async e=>{", start+1);
  const body=literature.slice(start,end);
  assert.ok(start >= 0 && end > start);
  assert.ok(body.indexOf('await filePut(id,file)') < body.indexOf('if(!saveProgramas())'));
  assert.ok(body.indexOf('if(!saveProgramas())') < body.indexOf('await fileDelete(id)'));
  assert.match(body, /programas=previousProgramas/);
});


test('Mi Organizador conserva una copia temporal al reemplazar adjuntos y revierte si falla persistencia', () => {
  const start=html.indexOf("if(el.matches('#miOrganizerPanel input[type=\"file\"][data-file]'))");
  const end=html.indexOf("finally{el.value='';}}});", start);
  const body=html.slice(start,end);
  assert.ok(start >= 0 && end > start);
  assert.ok(body.indexOf("await filePut(backupId,previousFile)") < body.indexOf('await filePut(r.id,f)'));
  assert.ok(body.indexOf('if(!persist())') < body.indexOf('await fileDel(backupId)'));
  assert.match(body, /await filePut\(r\.id,previousFile\)/);
});


test('Mi Organizador revierte ediciones de campos cuando falla la persistencia', () => {
  assert.match(html, /const field=el\.dataset\.field,previous=r\[field\];r\[field\]=el\.value;if\(!persist\(\)\)\{r\[field\]=previous;el\.value=previous\?\?''/);
  assert.match(html, /const previous=r\.status;r\.status=el\.value;if\(!persist\(\)\)\{r\.status=previous/);
  assert.match(html, /const previous=r\.date;r\.date=el\.value;if\(!persist\(\)\)\{r\.date=previous/);
});

test('Mi Organizador no agrega una fila si no puede guardar el nuevo registro', () => {
  assert.match(html, /const previousRows=rows;const created=newRow\(\);rows=\[\.\.\.rows,created\];if\(!persist\(\)\)\{rows=previousRows/);
});

test('Literatura revierte ediciones y acciones de creación o limpieza cuando falla el guardado', () => {
  assert.match(literature, /const field=el\.dataset\.litField,previous=r\[field\]/);
  assert.match(literature, /if\(!save\(\)\)\{r\[field\]=previous;selectedId=previousSelectedId/);
  assert.match(literature, /const previousDate=r\.resguardoDate,previousSelectedId=selectedId;r\.resguardoDate='';selectedId=r\.id;if\(!save\(\)\)\{r\.resguardoDate=previousDate/);
  assert.match(literature, /const r=newRow\(\),previousRows=rows,previousSelectedId=selectedId;rows=\[\.\.\.rows,r\];selectedId=r\.id;if\(!save\(\)\)\{rows=previousRows/);
});
