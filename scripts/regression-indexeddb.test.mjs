import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../literatura.js', import.meta.url), 'utf8');
const start = source.indexOf('function db(){');
const end = source.indexOf('function esc(', start);
assert.notEqual(start, -1, 'No se encontró la función db()');
assert.notEqual(end, -1, 'No se encontró el final de las funciones IndexedDB');
const storageFunctions = source.slice(start, end);

function createIndexedDB() {
  const records = new Map();
  let openCount = 0;
  const db = {
    objectStoreNames: { contains: name => name === 'attachments' },
    createObjectStore() {},
    transaction(storeName, mode) {
      assert.equal(storeName, 'attachments');
      assert.ok(mode === undefined || mode === 'readonly' || mode === 'readwrite');
      return {
        objectStore() {
          return {
            put(value, key) {
              records.set(key, value);
              return {};
            },
            get(key) {
              const request = {};
              queueMicrotask(() => {
                request.result = records.get(key);
                request.onsuccess?.();
              });
              return request;
            },
            delete(key) {
              records.delete(key);
              return {};
            }
          };
        },
        set oncomplete(callback) { queueMicrotask(() => callback?.()); },
        set onerror(callback) { this._onerror = callback; }
      };
    }
  };
  return {
    records,
    get openCount() { return openCount; },
    open(name, version) {
      assert.equal(name, 'miAgendaLiteraturaFiles_v1');
      assert.equal(version, 1);
      openCount++;
      const request = {};
      queueMicrotask(() => {
        request.result = db;
        request.onsuccess?.();
      });
      return request;
    }
  };
}
function contextFor(idb) {
  const context = { window: { indexedDB: idb }, indexedDB: idb, Promise, Error, queueMicrotask };
  vm.runInNewContext("const DB='miAgendaLiteraturaFiles_v1', STORE='attachments'; let dbPromise = null;" + storageFunctions + '\nthis.filePut=filePut; this.fileGet=fileGet; this.fileDelete=fileDelete; this.db=db;', context);
  return context;
}

test('abre IndexedDB una sola vez y reutiliza la conexión', async () => {
  const idb = createIndexedDB();
  const ctx = contextFor(idb);
  await ctx.db();
  await ctx.db();
  assert.equal(idb.openCount, 1);
});
test('guarda y recupera un archivo adjunto por identificador', async () => {
  const idb = createIndexedDB();
  const ctx = contextFor(idb);
  const file = { name: 'programa-prueba.pdf', type: 'application/pdf', size: 123 };
  await ctx.filePut('adjunto-prueba', file);
  const recovered = await ctx.fileGet('adjunto-prueba');
  assert.equal(recovered.name, file.name);
  assert.equal(recovered.type, file.type);
  assert.equal(recovered.size, file.size);
});
test('devuelve null cuando el adjunto no existe', async () => {
  const ctx = contextFor(createIndexedDB());
  assert.equal(await ctx.fileGet('no-existe'), null);
});
test('elimina únicamente el adjunto indicado', async () => {
  const idb = createIndexedDB();
  const ctx = contextFor(idb);
  await ctx.filePut('conservar', { name: 'conservar.pdf' });
  await ctx.filePut('eliminar', { name: 'eliminar.pdf' });
  await ctx.fileDelete('eliminar');
  assert.equal(await ctx.fileGet('eliminar'), null);
  assert.equal((await ctx.fileGet('conservar')).name, 'conservar.pdf');
});
test('reporta claramente cuando IndexedDB no está disponible', async () => {
  const ctx = contextFor(undefined);
  await assert.rejects(ctx.db(), /IndexedDB no disponible/);
});
