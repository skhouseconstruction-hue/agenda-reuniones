/**
 * Private attachment storage with organization-scoped PostgreSQL metadata.
 * Objects are immutable: replacing a file means uploading a new fileId.
 * PostgreSQL RLS is the authorization boundary; no service key is used.
 */
const BUCKET = 'mi-agenda-private';
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const METADATA_COLUMNS = 'id, organization_id, module_key, record_key, attachment_key, file_id, bucket_id, object_path, file_name, mime_type, size_bytes, last_modified, uploaded_by, created_at';

function text(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(label + ' is required.');
  return value.trim();
}
function safeModule(value) {
  const key = text(value, 'moduleKey');
  if (!/^[a-z0-9_-]{1,100}$/i.test(key)) throw new TypeError('moduleKey contains unsupported characters.');
  return key;
}
function safeFileName(value) {
  const name = text(value, 'fileName').split(/[\\/]/).pop()
    .replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 180);
  return name || 'attachment';
}
function safeAttachmentKey(value = 'default') {
  const key = text(value, 'attachmentKey');
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(key)) throw new TypeError('attachmentKey contains unsupported characters.');
  return key;
}
function safeRecordSegment(value) {
  const key = text(value, 'recordKey');
  if (key.length > 180) throw new RangeError('recordKey cannot exceed 180 characters.');
  return Array.from(new TextEncoder().encode(key), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
function safeFileId(value) {
  const id = text(value, 'fileId');
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new TypeError('fileId contains unsupported characters.');
  return id;
}
function requireBlob(file) {
  if (!file || typeof file.arrayBuffer !== 'function' || !Number.isFinite(file.size)) {
    throw new TypeError('A File or Blob is required.');
  }
  if (file.size > MAX_FILE_SIZE) throw new RangeError('Attachments cannot exceed 50 MB.');
}
function unwrap(result) {
  if (result.error) throw result.error;
  return result.data;
}

export function createAttachmentStorage({ client, organizationId }) {
  if (!client?.storage?.from || typeof client.from !== 'function') {
    throw new TypeError('A configured Supabase client is required.');
  }
  const orgId = text(organizationId, 'organizationId');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orgId)) {
    throw new TypeError('organizationId must be a UUID.');
  }
  const bucket = client.storage.from(BUCKET);

  function objectPath(moduleKey, recordKey, fileId, fileName) {
    return [
      orgId,
      safeModule(moduleKey),
      safeRecordSegment(recordKey),
      safeFileId(fileId) + '-' + safeFileName(fileName)
    ].join('/');
  }

  async function findMetadata(moduleKey, recordKey, attachmentKey, fileId) {
    const result = await client.from('record_attachments')
      .select(METADATA_COLUMNS)
      .eq('organization_id', orgId)
      .eq('module_key', safeModule(moduleKey))
      .eq('record_key', text(recordKey, 'recordKey'))
      .eq('attachment_key', safeAttachmentKey(attachmentKey))
      .eq('file_id', safeFileId(fileId))
      .maybeSingle();
    const row = unwrap(result);
    if (!row) throw new Error('Attachment metadata was not found or is not accessible.');
    if (row.bucket_id !== BUCKET) throw new Error('Attachment metadata points to an unexpected bucket.');
    return row;
  }

  return Object.freeze({
    async upload({ moduleKey, recordKey, attachmentKey = 'default', file, fileId = crypto.randomUUID() }) {
      requireBlob(file);
      const module = safeModule(moduleKey);
      const record = text(recordKey, 'recordKey');
      const slot = safeAttachmentKey(attachmentKey);
      const id = safeFileId(fileId);
      const name = safeFileName(file.name || 'attachment');
      const path = objectPath(module, record, id, name);
      unwrap(await bucket.upload(path, file, {
        upsert: false,
        contentType: file.type || 'application/octet-stream',
        cacheControl: '3600'
      }));

      const metadata = {
        organization_id: orgId,
        module_key: module,
        record_key: record,
        attachment_key: slot,
        file_id: id,
        bucket_id: BUCKET,
        object_path: path,
        file_name: name,
        mime_type: file.type || 'application/octet-stream',
        size_bytes: file.size,
        last_modified: Number.isFinite(file.lastModified) ? file.lastModified : null
      };
      try {
        const row = unwrap(await client.from('record_attachments')
          .insert(metadata).select(METADATA_COLUMNS).single());
        return {
          ...row,
          bucket: BUCKET,
          fileId: id,
          attachmentKey: slot,
          name,
          mimeType: metadata.mime_type,
          size: file.size,
          lastModified: metadata.last_modified
        };
      } catch (error) {
        const cleanup = await bucket.remove([path]);
        if (cleanup.error) {
          throw new Error('Attachment metadata could not be saved and object cleanup also failed: ' +
            String(error?.message || error) + '; ' + String(cleanup.error?.message || cleanup.error));
        }
        throw error;
      }
    },

    async list({ moduleKey, recordKey, attachmentKey = null }) {
      let resultQuery = client.from('record_attachments')
        .select(METADATA_COLUMNS)
        .eq('organization_id', orgId)
        .eq('module_key', safeModule(moduleKey))
        .eq('record_key', text(recordKey, 'recordKey'));
      if (attachmentKey !== null) resultQuery = resultQuery.eq('attachment_key', safeAttachmentKey(attachmentKey));
      const result = await resultQuery.order('created_at', { ascending: true });
      return unwrap(result) || [];
    },

    async download({ moduleKey, recordKey, attachment }) {
      if (!attachment || (attachment.bucket_id && attachment.bucket_id !== BUCKET) ||
          (attachment.bucket && attachment.bucket !== BUCKET)) {
        throw new TypeError('Invalid Mi Agenda attachment metadata.');
      }
      const row = await findMetadata(moduleKey, recordKey, attachment.attachment_key || attachment.attachmentKey || 'default', attachment.file_id || attachment.fileId);
      return unwrap(await bucket.download(row.object_path));
    },

    async remove({ moduleKey, recordKey, attachment }) {
      if (!attachment || (attachment.bucket_id && attachment.bucket_id !== BUCKET) ||
          (attachment.bucket && attachment.bucket !== BUCKET)) {
        throw new TypeError('Invalid Mi Agenda attachment metadata.');
      }
      const module = safeModule(moduleKey);
      const record = text(recordKey, 'recordKey');
      const slot = attachment.attachment_key || attachment.attachmentKey || 'default';
      const row = await findMetadata(module, record, slot, attachment.file_id || attachment.fileId);
      unwrap(await bucket.remove([row.object_path]));
      const result = await client.from('record_attachments').delete()
        .eq('organization_id', orgId)
        .eq('module_key', module)
        .eq('record_key', record)
        .eq('attachment_key', row.attachment_key)
        .eq('file_id', row.file_id)
        .select('id');
      const deleted = unwrap(result) || [];
      if (!deleted.length) throw new Error('The file was removed but its metadata could not be deleted; contact an administrator.');
      return true;
    }
  });
}
