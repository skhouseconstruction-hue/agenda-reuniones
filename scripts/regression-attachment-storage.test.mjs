import test from 'node:test';
import assert from 'node:assert/strict';
import { createAttachmentStorage } from '../supabase/attachments.mjs';

const org = '11111111-2222-4333-8444-555555555555';
const file = {
  name: 'programa.pdf',
  type: 'application/pdf',
  size: 2,
  lastModified: 123,
  async arrayBuffer() { return new Uint8Array([1, 2]).buffer; }
};

function fixture({ storageError = null, metadataError = null } = {}) {
  const calls = [];
  let metadata = null;
  const client = {
    storage: {
      from(bucket) {
        assert.equal(bucket, 'mi-agenda-private');
        return {
          async upload(path, value, options) {
            calls.push({ op: 'upload', path, file: value, options });
            return { data: { path }, error: storageError };
          },
          async download(path) {
            calls.push({ op: 'download', path });
            return { data: new Blob(['ok']), error: storageError };
          },
          async remove(paths) {
            calls.push({ op: 'remove', paths });
            return { data: paths, error: storageError };
          }
        };
      }
    },
    from(table) {
      assert.equal(table, 'record_attachments');
      const filters = [];
      let operation = 'select';
      let payload = null;
      const query = {
        select() { return this; },
        insert(value) { operation = 'insert'; payload = value; calls.push({ op: 'metadata-insert', value }); return this; },
        delete() { operation = 'delete'; return this; },
        eq(column, value) { filters.push([column, value]); return this; },
        maybeSingle() { return Promise.resolve({ data: metadata, error: null }); },
        single() {
          if (metadataError) return Promise.resolve({ data: null, error: metadataError });
          metadata = {
            id: 'meta-1', ...payload,
            file_name: payload.file_name,
            size_bytes: payload.size_bytes
          };
          return Promise.resolve({ data: metadata, error: null });
        },
        order() { return this; },
        then(resolve, reject) {
          if (operation === 'delete') {
            calls.push({ op: 'metadata-delete', filters });
            const result = metadata ? [{ id: metadata.id }] : [];
            metadata = null;
            return Promise.resolve({ data: result, error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: metadata ? [metadata] : [], error: null }).then(resolve, reject);
        }
      };
      return query;
    }
  };
  return { storage: createAttachmentStorage({ client, organizationId: org }), calls };
}

test('uploads object and persists organization/module/record metadata without overwrite', async () => {
  const { storage, calls } = fixture();
  const meta = await storage.upload({
    moduleKey: 'literatura', recordKey: 'reunion 1', file, fileId: 'file-1'
  });
  const path = org + '/literatura/7265756e696f6e2031/file-1-programa.pdf';
  assert.equal(meta.bucket_id, 'mi-agenda-private');
  assert.equal(meta.object_path, path);
  assert.equal(meta.fileId, 'file-1');
  assert.equal(calls[0].options.upsert, false);
  assert.equal(calls[0].options.contentType, 'application/pdf');
  assert.deepEqual(calls[1], {
    op: 'metadata-insert',
    value: {
      organization_id: org,
      module_key: 'literatura',
      record_key: 'reunion 1',
      attachment_key: 'default',
      file_id: 'file-1',
      bucket_id: 'mi-agenda-private',
      object_path: path,
      file_name: 'programa.pdf',
      mime_type: 'application/pdf',
      size_bytes: 2,
      last_modified: 123
    }
  });
});

test('downloads by trusted database object path and removes metadata after binary removal', async () => {
  const { storage, calls } = fixture();
  const meta = await storage.upload({
    moduleKey: 'agenda', recordKey: 'event-2', attachmentKey: 'weekImage', file, fileId: 'file-2'
  });
  const blob = await storage.download({
    moduleKey: 'agenda', recordKey: 'event-2', attachment: meta
  });
  assert.ok(blob instanceof Blob);
  await storage.remove({ moduleKey: 'agenda', recordKey: 'event-2', attachment: meta });
  assert.equal(meta.attachment_key, 'weekImage');
  assert.equal(calls.find(call => call.op === 'download').path, meta.object_path);
  assert.deepEqual(calls.find(call => call.op === 'remove').paths, [meta.object_path]);
  assert.ok(calls.some(call => call.op === 'metadata-delete'));
});

test('rejects path traversal, invalid organization identifiers and oversized files', async () => {
  const { storage } = fixture();
  await assert.rejects(storage.upload({ moduleKey: '../other', recordKey: 'x', file, fileId: 'x' }), /moduleKey/);
  await assert.rejects(storage.upload({ moduleKey: 'agenda', recordKey: 'x', file, fileId: '../x' }), /fileId/);
  await assert.rejects(storage.download({ moduleKey: 'agenda', recordKey: 'x', attachment: { bucket: 'public', fileId: 'x' } }), /metadata/);
  await assert.rejects(storage.upload({
    moduleKey: 'agenda', recordKey: 'x',
    file: { ...file, size: 50 * 1024 * 1024 + 1 }, fileId: 'x'
  }), /50 MB/);
  assert.throws(() => createAttachmentStorage({
    client: { storage: { from() {} }, from() {} }, organizationId: 'not-a-uuid'
  }), /UUID/);
});

test('cleans up the uploaded object if metadata insertion fails', async () => {
  const expected = new Error('row-level security denied');
  const { storage, calls } = fixture({ metadataError: expected });
  await assert.rejects(storage.upload({
    moduleKey: 'agenda', recordKey: 'event-1', file, fileId: 'file-3'
  }), /row-level security denied/);
  assert.equal(calls.filter(call => call.op === 'remove').length, 1);
});

test('surfaces Storage errors without masking them', async () => {
  const expected = new Error('permission denied');
  const { storage } = fixture({ storageError: expected });
  await assert.rejects(storage.upload({
    moduleKey: 'agenda', recordKey: 'event-1', file, fileId: 'file-4'
  }), /permission denied/);
});
