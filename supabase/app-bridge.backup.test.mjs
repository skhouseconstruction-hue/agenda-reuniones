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
