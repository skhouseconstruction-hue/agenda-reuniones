import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('./app-bridge.js', import.meta.url), 'utf8');
const context = vm.createContext({ Blob, events: [], save() { return true; }, window: {}, console });
vm.runInContext(source, context, { filename: 'app-bridge.js' });

test('el respaldo compara el contenido binario real de los adjuntos', async () => {
  const original = new Blob([new Uint8Array([0, 1, 2, 255])], { type: 'application/pdf' });
  const sameBytes = new Blob([new Uint8Array([0, 1, 2, 255])], { type: 'application/pdf' });
  const changedBytesSameSize = new Blob([new Uint8Array([0, 1, 3, 255])], { type: 'application/pdf' });

  assert.equal(await context.cloudBlobBytesEqual(original, sameBytes), true);
  assert.equal(await context.cloudBlobBytesEqual(original, changedBytesSameSize), false);
});

test('el respaldo rechaza adjuntos con tamaño o tipo diferente', async () => {
  const original = new Blob(['contenido'], { type: 'application/pdf' });
  assert.equal(await context.cloudBlobBytesEqual(original, new Blob(['otro'], { type: 'application/pdf' })), false);
  assert.equal(await context.cloudBlobBytesEqual(original, new Blob(['contenido'], { type: 'text/plain' })), false);
  assert.equal(await context.cloudBlobBytesEqual(original, null), false);
});
test('el respaldo compara archivos grandes por bloques de 1 MiB sin leer el archivo completo en memoria', async () => {
  const chunkSize = 1024 * 1024;
  const bytes = new Uint8Array(chunkSize * 2 + 17);
  bytes.fill(7);
  const changed = bytes.slice();
  changed[chunkSize + 3] = 8;
  const sliceSizes = [];
  class TrackedBlob extends Blob {
    slice(start, end, type) {
      sliceSizes.push(end - start);
      return super.slice(start, end, type);
    }
  }
  const original = new TrackedBlob([bytes], { type: 'application/octet-stream' });
  const identical = new TrackedBlob([bytes], { type: 'application/octet-stream' });
  const different = new TrackedBlob([changed], { type: 'application/octet-stream' });

  assert.equal(await context.cloudBlobBytesEqual(original, identical), true);
  assert.equal(await context.cloudBlobBytesEqual(original, different), false);
  assert.ok(sliceSizes.length >= 12);
  assert.ok(sliceSizes.every((size) => size > 0 && size <= chunkSize));
});

