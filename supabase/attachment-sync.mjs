/**
 * Synchronizes binary attachments only after their parent records exist in app_records.
 * Local data is retained; this module never deletes local files.
 */
const MAX_FILE_SIZE = 50 * 1024 * 1024;

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function stableFileId(moduleKey, recordKey, attachmentKey, index, file) {
  if (!file || typeof file.arrayBuffer !== 'function') throw new TypeError('A local attachment must be a Blob or File.');
  if (file.size > MAX_FILE_SIZE) throw new RangeError('Attachment exceeds 50 MB: ' + (file.name || 'archivo'));
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const safeName = String(file.name || 'archivo').trim().split(/[\\/]/).pop()
    .replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 180) || 'attachment';
  // Do not include array position or lastModified: both can change between devices.
  const seed = [moduleKey, recordKey, attachmentKey, safeName,
    file.type || 'application/octet-stream', file.size, bytesToHex(new Uint8Array(digest))].join('|');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
  return 'f_' + bytesToHex(new Uint8Array(hash)).slice(0, 56);
}

function validateBridge(bridge) {
  for (const method of ['readLocalAttachments', 'saveRemoteAttachment']) {
    if (typeof bridge?.[method] !== 'function') throw new TypeError('Attachment bridge is missing ' + method + '.');
  }
}

export function createAttachmentSync({ storage, bridge }) {
  if (!storage || typeof storage.list !== 'function' || typeof storage.upload !== 'function' ||
      typeof storage.download !== 'function') throw new TypeError('A configured private attachment storage is required.');
  validateBridge(bridge);

  async function publishRecord(moduleKey, recordKey) {
    const local = await bridge.readLocalAttachments(moduleKey, recordKey);
    if (!Array.isArray(local)) throw new TypeError('Local attachments must be returned as an array.');
    const remote = await storage.list({ moduleKey, recordKey });
    const known = new Set(remote.map((item) => item.file_id));
    let uploaded = 0;
    for (let index = 0; index < local.length; index += 1) {
      const item = local[index];
      const fileId = await stableFileId(moduleKey, recordKey, item.attachmentKey || 'default', item.index ?? index, item.file);
      if (known.has(fileId)) continue;
      await storage.upload({
        moduleKey, recordKey, attachmentKey: item.attachmentKey || 'default',
        file: item.file, fileId
      });
      known.add(fileId);
      uploaded += 1;
    }
    // Confirm that every local file has a matching remote metadata record.
    const verified = await storage.list({ moduleKey, recordKey });
    const verifiedIds = new Set(verified.map((item) => item.file_id));
    for (const item of local) {
      const expected = await stableFileId(moduleKey, recordKey, item.attachmentKey || 'default', item.index ?? 0, item.file);
      if (!verifiedIds.has(expected)) throw new Error('No se pudo verificar en la nube el adjunto ' + (item.file.name || 'archivo') + '.');
    }
    return { uploaded, total: local.length };
  }

  async function checkRecord(moduleKey, recordKey) {
    return storage.list({ moduleKey, recordKey });
  }

  async function applyRecord(moduleKey, recordKey) {
    const remote = await storage.list({ moduleKey, recordKey });
    const local = await bridge.readLocalAttachments(moduleKey, recordKey);
    const known = new Set();
    for (let index = 0; index < local.length; index += 1) {
      const item = local[index];
      known.add(await stableFileId(moduleKey, recordKey, item.attachmentKey || 'default', item.index ?? index, item.file));
    }
    let downloaded = 0;
    for (const attachment of remote) {
      if (known.has(attachment.file_id)) continue;
      const blob = await storage.download({ moduleKey, recordKey, attachment });
      const downloadedFile = new File([blob], attachment.file_name || 'archivo', {
        type: attachment.mime_type || blob.type || 'application/octet-stream',
        lastModified: Number.isFinite(Number(attachment.last_modified)) ? Number(attachment.last_modified) : 0
      });
      const downloadedId = await stableFileId(moduleKey, recordKey, attachment.attachment_key || 'default', 0, downloadedFile);
      // Older attachments may use pre-hash IDs; validate every new content-addressed ID.
      if (String(attachment.file_id || '').startsWith('f_') && downloadedId !== attachment.file_id) {
        throw new Error('La verificación de integridad falló para el adjunto ' + (attachment.file_name || 'archivo') + '.');
      }
      await bridge.saveRemoteAttachment(moduleKey, recordKey, {
        attachmentKey: attachment.attachment_key,
        fileId: attachment.file_id,
        name: attachment.file_name,
        type: attachment.mime_type,
        size: attachment.size_bytes,
        lastModified: attachment.last_modified,
        blob
      });
      downloaded += 1;
    }
    return { downloaded, total: remote.length };
  }

  return Object.freeze({ checkRecord, publishRecord, applyRecord });
}
