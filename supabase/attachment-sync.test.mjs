import test from 'node:test';
import assert from 'node:assert/strict';
import { createAttachmentSync } from './attachment-sync.mjs';

function fixture() {
  const remote = new Map();
  const local = new Map();
  const calls = { uploads: 0, downloads: 0, saved: 0 };
  const storage = {
    async list({ moduleKey, recordKey }) {
      return [...(remote.get(moduleKey + '|' + recordKey)?.values() || [])].map(({ file, ...metadata }) => metadata);
    },
    async upload(args) {
      calls.uploads += 1;
      const key = args.moduleKey + '|' + args.recordKey;
      const rows = remote.get(key) || new Map();
      rows.set(args.fileId, {
        file_id: args.fileId, attachment_key: args.attachmentKey,
        file_name: args.file.name, mime_type: args.file.type,
        size_bytes: args.file.size, last_modified: args.file.lastModified, file: args.file
      });
      remote.set(key, rows);
    },
    async download({ attachment }) {
      calls.downloads += 1;
      const row = remote.get([...remote.keys()].find((key) => key.endsWith('|' + attachment.record_key)) || '')?.get(attachment.file_id);
      if (row?.file) return row.file;
      for (const rows of remote.values()) if (rows.has(attachment.file_id)) return rows.get(attachment.file_id).file;
      return new Blob(['remote content'], { type: attachment.mime_type });
    }
  };
  const bridge = {
    async readLocalAttachments(moduleKey, recordKey) {
      return (local.get(moduleKey + '|' + recordKey) || []).slice();
    },
    async saveRemoteAttachment(moduleKey, recordKey, attachment) {
      calls.saved += 1;
      const key = moduleKey + '|' + recordKey;
      const rows = local.get(key) || [];
      const file = new File([attachment.blob], attachment.name, { type: attachment.type });
      rows.push({ attachmentKey: attachment.attachmentKey, index: rows.length, file });
      local.set(key, rows);
    }
  };
  return { sync: createAttachmentSync({ storage, bridge }), local, remote, calls };
}

test('publishes each local attachment once and retries safely using deterministic file IDs', async () => {
  const f = fixture();
  const file = new Blob(['local content'], { type: 'application/pdf' });
  Object.defineProperty(file, 'name', { value: 'minutes.pdf' });
  f.local.set('agenda|meeting-1', [{ attachmentKey: 'default', index: 0, file }]);
  const first = await f.sync.publishRecord('agenda', 'meeting-1');
  const second = await f.sync.publishRecord('agenda', 'meeting-1');
  assert.equal(first.uploaded, 1);
  assert.equal(second.uploaded, 0);
  assert.equal(f.calls.uploads, 1);
});

test('downloads cloud files into the existing local storage bridge', async () => {
  const f = fixture();
  f.remote.set('next_visit|visit-1', new Map([['remote-file', {
    file_id: 'remote-file', attachment_key: 'weekImage',
    file_name: 'map.png', mime_type: 'image/png', size_bytes: 14, last_modified: null
  }]]));
  const result = await f.sync.applyRecord('next_visit', 'visit-1');
  assert.equal(result.downloaded, 1);
  assert.equal(f.calls.downloads, 1);
  assert.equal(f.calls.saved, 1);
});

test('keeps module and slot boundaries when publishing', async () => {
  const f = fixture();
  const file = new Blob(['video'], { type: 'video/mp4' });
  Object.defineProperty(file, 'name', { value: 'clip.mp4' });
  f.local.set('next_visit|visit-2', [{ attachmentKey: 'extraSpeech_abc_video', index: 0, file }]);
  const result = await f.sync.publishRecord('next_visit', 'visit-2');
  const rows = [...f.remote.get('next_visit|visit-2').values()];
  assert.equal(result.uploaded, 1);
  assert.equal(rows[0].attachment_key, 'extraSpeech_abc_video');
});

test('file identity does not change when another local file is removed and array positions shift', async () => {
  const f = fixture();
  const first = new Blob(['first'], { type: 'application/pdf' });
  const second = new Blob(['second'], { type: 'application/pdf' });
  Object.defineProperty(first, 'name', { value: 'first.pdf' });
  Object.defineProperty(second, 'name', { value: 'second.pdf' });
  f.local.set('agenda|meeting-2', [
    { attachmentKey: 'default', index: 0, file: first },
    { attachmentKey: 'default', index: 1, file: second }
  ]);
  await f.sync.publishRecord('agenda', 'meeting-2');
  f.local.set('agenda|meeting-2', [{ attachmentKey: 'default', index: 0, file: second }]);
  const retry = await f.sync.publishRecord('agenda', 'meeting-2');
  assert.equal(retry.uploaded, 0);
  assert.equal(f.calls.uploads, 2);
});

test('a second device does not download the same file twice after restoring it locally', async () => {
  const f = fixture();
  const file = new Blob(['same binary'], { type: 'application/pdf' });
  Object.defineProperty(file, 'name', { value: 'agenda.pdf' });
  f.local.set('agenda|meeting-3', [{ attachmentKey: 'default', index: 0, file }]);
  await f.sync.publishRecord('agenda', 'meeting-3');
  f.local.set('agenda|meeting-3', []);
  const first = await f.sync.applyRecord('agenda', 'meeting-3');
  const second = await f.sync.applyRecord('agenda', 'meeting-3');
  assert.equal(first.downloaded, 1);
  assert.equal(second.downloaded, 0);
  assert.equal(f.calls.downloads, 1);
});
