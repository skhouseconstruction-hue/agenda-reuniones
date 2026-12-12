import test from 'node:test';
import assert from 'node:assert/strict';
import { createAttachmentStorage } from '../supabase/attachments.mjs';

const org = '11111111-2222-4333-8444-555555555555';
function fixture({ error = null } = {}) {
  const calls = [];
  const client = {
    storage: {
      from(bucket) {
        assert.equal(bucket, 'mi-agenda-private');
        return {
          async upload(path, file, options) { calls.push({ op: 'upload', path, file, options }); return { data: { path }, error }; },
          async download(path) { calls.push({ op: 'download', path }); return { data: new Blob(['ok']), error }; },
          async remove(paths) { calls.push({ op: 'remove', paths }); return { data: paths, error }; }
        };
      }
    }
  };
  return { storage: createAttachmentStorage({ client, organizationId: org }), calls };
}
const file = { name: 'programa.pdf', type: 'application/pdf', size: 2, async arrayBuffer() { return new Uint8Array([1, 2]).buffer; } };

test('uploads to a private org/module/record path without overwrite', async () => {
  const { storage, calls } = fixture();
  const meta = await storage.upload({ moduleKey: 'literatura', recordKey: 'reunion 1', file, fileId: 'file-1' });
  assert.equal(meta.bucket, 'mi-agenda-private');
  assert.equal(meta.path, org + '/literatura/reunion%201/file-1-programa.pdf');
  assert.equal(calls[0].options.upsert, false);
  assert.equal(calls[0].options.contentType, 'application/pdf');
});

test('downloads and removes only the attachment path', async () => {
  const { storage, calls } = fixture();
  const attachment = { bucket: 'mi-agenda-private', fileId: 'file-2', name: 'nota.pdf' };
  await storage.download({ moduleKey: 'agenda', recordKey: 'event-2', attachment });
  await storage.remove({ moduleKey: 'agenda', recordKey: 'event-2', attachment });
  const path = org + '/agenda/event-2/file-2-nota.pdf';
  assert.deepEqual(calls[0], { op: 'download', path });
  assert.deepEqual(calls[1], { op: 'remove', paths: [path] });
});

test('rejects path traversal and invalid organization identifiers', async () => {
  const { storage } = fixture();
  await assert.rejects(storage.upload({ moduleKey: '../other', recordKey: 'x', file }), /moduleKey/);
  await assert.rejects(storage.download({ moduleKey: 'agenda', recordKey: 'x', attachment: { bucket: 'public', fileId: 'x', name: 'x' } }), /metadata/);
  assert.throws(() => createAttachmentStorage({ client: { storage: { from() {} } }, organizationId: 'not-a-uuid' }), /UUID/);
});

test('surfaces Storage errors without masking them', async () => {
  const expected = new Error('permission denied');
  const { storage } = fixture({ error: expected });
  await assert.rejects(storage.upload({ moduleKey: 'agenda', recordKey: 'x', file, fileId: 'f' }), /permission denied/);
});
