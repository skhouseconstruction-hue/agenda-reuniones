/**
 * Private attachment storage for Mi Agenda.
 * Object layout: <organization UUID>/<module key>/<encoded record key>/<file UUID>-<safe name>
 * RLS on storage.objects is the authorization boundary; no service key is used here.
 */
const BUCKET = 'mi-agenda-private';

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
  const name = text(value, 'fileName').split(/[\\/]/).pop().replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 120);
  return name || 'attachment';
}
function requireBlob(file) {
  if (!file || typeof file.arrayBuffer !== 'function' || !Number.isFinite(file.size)) {
    throw new TypeError('A File or Blob is required.');
  }
}
function unwrap(result) {
  if (result.error) throw result.error;
  return result.data;
}

export function createAttachmentStorage({ client, organizationId }) {
  if (!client?.storage?.from) throw new TypeError('A configured Supabase client is required.');
  const orgId = text(organizationId, 'organizationId');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orgId)) {
    throw new TypeError('organizationId must be a UUID.');
  }
  const bucket = client.storage.from(BUCKET);

  function objectPath(moduleKey, recordKey, fileId, fileName) {
    const module = safeModule(moduleKey);
    const record = text(recordKey, 'recordKey');
    const id = text(fileId, 'fileId');
    if (/[\\/]/.test(id)) throw new TypeError('fileId cannot contain path separators.');
    return [orgId, module, encodeURIComponent(record), id + '-' + safeFileName(fileName)].join('/');
  }

  return Object.freeze({
    async upload({ moduleKey, recordKey, file, fileId = crypto.randomUUID() }) {
      requireBlob(file);
      const path = objectPath(moduleKey, recordKey, fileId, file.name || 'attachment');
      const result = await bucket.upload(path, file, {
        upsert: false,
        contentType: file.type || 'application/octet-stream',
        cacheControl: '3600'
      });
      unwrap(result);
      return {
        bucket: BUCKET,
        path,
        fileId,
        name: file.name || 'attachment',
        mimeType: file.type || 'application/octet-stream',
        size: file.size,
        lastModified: Number.isFinite(file.lastModified) ? file.lastModified : null
      };
    },

    async download({ moduleKey, recordKey, attachment }) {
      if (!attachment || attachment.bucket !== BUCKET) throw new TypeError('Invalid Mi Agenda attachment metadata.');
      const path = objectPath(moduleKey, recordKey, attachment.fileId, attachment.name);
      return unwrap(await bucket.download(path));
    },

    async remove({ moduleKey, recordKey, attachment }) {
      if (!attachment || attachment.bucket !== BUCKET) throw new TypeError('Invalid Mi Agenda attachment metadata.');
      const path = objectPath(moduleKey, recordKey, attachment.fileId, attachment.name);
      return unwrap(await bucket.remove([path]));
    }
  });
}
