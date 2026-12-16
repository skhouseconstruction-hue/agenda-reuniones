/* Narrow bridge to the existing Agenda-Reuniones storage functions. */
const CLOUD_SYNC_BACKUP_KEY = 'mi_agenda_cloud_sync_prechange_backup_v1';

function cloudDataUrlToBlob(value, type) {
  const parts = String(value || '').split(',');
  if (parts.length < 2) throw new Error('El archivo local tiene un formato inválido.');
  const raw = atob(parts.slice(1).join(','));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return new Blob([bytes], { type: type || parts[0].match(/data:([^;]+)/)?.[1] || 'application/octet-stream' });
}
function cloudBlobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('No se pudo preparar el archivo para guardarlo localmente.'));
    reader.readAsDataURL(blob);
  });
}
function cloudAsFile(blob, name, type, lastModified) {
  return new File([blob], name || 'archivo', {
    type: type || blob.type || 'application/octet-stream',
    lastModified: Number.isFinite(Number(lastModified)) ? Number(lastModified) : 0
  });
}
function cloudOpenBackupDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('mi_agenda_cloud_sync_backups_v1', 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('snapshots')) {
        request.result.createObjectStore('snapshots');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('No se pudo abrir el almacenamiento de respaldos.'));
  });
}
async function cloudReadAllMedia() {
  const db = await cloudOpenNextVisitDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('media', 'readonly');
      const store = tx.objectStore('media');
      const keys = store.getAllKeys();
      const values = store.getAll();
      tx.oncomplete = () => resolve((keys.result || []).map((key, index) => ({
        key, value: values.result[index]
      })));
      tx.onerror = () => reject(tx.error || new Error('No se pudo respaldar Próxima visita.'));
      tx.onabort = () => reject(tx.error || new Error('Se canceló el respaldo de Próxima visita.'));
    });
  } finally { db.close(); }
}

function cloudOpenOrganizerDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('miAgendaOrganizerFiles_v1', 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('attachments')) request.result.createObjectStore('attachments');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('No se pudo abrir Mi Organizador.'));
  });
}
async function cloudReadOrganizerFiles() {
  const db = await cloudOpenOrganizerDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('attachments', 'readonly');
      const store = tx.objectStore('attachments');
      const keys = store.getAllKeys(), values = store.getAll();
      tx.oncomplete = () => resolve((keys.result || []).map((key, index) => ({ key, value: values.result[index] })));
      tx.onerror = () => reject(tx.error || new Error('No se pudieron respaldar los adjuntos de Mi Organizador.'));
      tx.onabort = () => reject(tx.error || new Error('Se canceló el respaldo de Mi Organizador.'));
    });
  } finally { db.close(); }
}
async function cloudGetOrganizerFile(recordKey) {
  const db = await cloudOpenOrganizerDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('attachments', 'readonly');
      const request = tx.objectStore('attachments').get(String(recordKey));
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error('No se pudo leer el adjunto de Mi Organizador.'));
    });
  } finally { db.close(); }
}
async function cloudPutOrganizerFile(recordKey, file) {
  const db = await cloudOpenOrganizerDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('attachments', 'readwrite');
      tx.objectStore('attachments').put(file, String(recordKey));
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('No se pudo guardar el adjunto de Mi Organizador.'));
      tx.onabort = () => reject(tx.error || new Error('Se canceló el guardado del adjunto de Mi Organizador.'));
    });
  } finally { db.close(); }
}
function cloudReadOrganizerRows() {
  if (typeof window.miOrganizerSyncBridge?.readRows === 'function') return window.miOrganizerSyncBridge.readRows();
  let rows;
  try { rows = JSON.parse(localStorage.getItem('miAgendaOrganizerRows_v1') || '[]'); }
  catch (error) { throw new Error('No se pudieron leer los registros de Mi Organizador.'); }
  if (!Array.isArray(rows)) throw new TypeError('Los registros de Mi Organizador no tienen el formato esperado.');
  return rows.map((row) => structuredClone(row));
}
function cloudWriteOrganizerRows(rows) {
  if (!Array.isArray(rows)) throw new TypeError('Los registros de Mi Organizador deben ser una lista.');
  if (typeof window.miOrganizerSyncBridge?.replaceRows === 'function') return window.miOrganizerSyncBridge.replaceRows(rows);
  const previous = localStorage.getItem('miAgendaOrganizerRows_v1');
  try {
    localStorage.setItem('miAgendaOrganizerRows_v1', JSON.stringify(rows));
    const verified = JSON.parse(localStorage.getItem('miAgendaOrganizerRows_v1') || 'null');
    if (!Array.isArray(verified) || JSON.stringify(verified) !== JSON.stringify(rows)) throw new Error('La verificación local no coincide.');
    return true;
  } catch (error) {
    if (previous === null) localStorage.removeItem('miAgendaOrganizerRows_v1');
    else localStorage.setItem('miAgendaOrganizerRows_v1', previous);
    throw new Error('No se pudieron guardar y verificar los registros de Mi Organizador. ' + String(error?.message || error));
  }
}

const CLOUD_BLOB_COMPARE_CHUNK_SIZE = 1024 * 1024;
async function cloudBlobBytesEqual(left, right) {
  if (!(left instanceof Blob) || !(right instanceof Blob) ||
      left.size !== right.size || left.type !== right.type) return false;
  // Compare bounded slices instead of materializing two full-file ArrayBuffers.
  // This keeps the extra working memory near 2 MiB even for 50 MiB attachments.
  for (let offset = 0; offset < left.size; offset += CLOUD_BLOB_COMPARE_CHUNK_SIZE) {
    const end = Math.min(offset + CLOUD_BLOB_COMPARE_CHUNK_SIZE, left.size);
    const [leftBuffer, rightBuffer] = await Promise.all([
      left.slice(offset, end).arrayBuffer(),
      right.slice(offset, end).arrayBuffer()
    ]);
    const leftBytes = new Uint8Array(leftBuffer);
    const rightBytes = new Uint8Array(rightBuffer);
    if (leftBytes.length !== rightBytes.length) return false;
    for (let index = 0; index < leftBytes.length; index += 1) {
      if (leftBytes[index] !== rightBytes[index]) return false;
    }
  }
  return true;
}

async function cloudWriteAndVerifyBackup(snapshot) {
  const db = await cloudOpenBackupDb();
  try {
    const key = 'pre-sync-' + Date.now() + '-' + crypto.randomUUID();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('snapshots', 'readwrite');
      tx.objectStore('snapshots').put(snapshot, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('No se pudo guardar el respaldo.'));
      tx.onabort = () => reject(tx.error || new Error('Se canceló el guardado del respaldo.'));
    });
    const saved = await new Promise((resolve, reject) => {
      const tx = db.transaction('snapshots', 'readonly');
      const request = tx.objectStore('snapshots').get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('No se pudo verificar el respaldo.'));
    });
    const mediaMetadataMatches = Array.isArray(saved?.nextVisitMedia) &&
      saved.nextVisitMedia.length === snapshot.nextVisitMedia.length &&
      saved.nextVisitMedia.every((entry, index) => {
        const original = snapshot.nextVisitMedia[index];
        if (entry.key !== original.key || !Array.isArray(entry.value) ||
            !Array.isArray(original.value) || entry.value.length !== original.value.length) return false;
        return entry.value.every((file, fileIndex) => {
          const source = original.value[fileIndex];
          return file?.name === source?.name && file?.type === source?.type &&
            file?.size === source?.size && file?.blob?.size === source?.blob?.size &&
            file?.blob?.type === source?.blob?.type;
        });
      });
    let mediaBytesMatch = mediaMetadataMatches;
    if (mediaMetadataMatches) {
      for (let entryIndex = 0; entryIndex < saved.nextVisitMedia.length && mediaBytesMatch; entryIndex += 1) {
        const savedFiles = saved.nextVisitMedia[entryIndex].value;
        const originalFiles = snapshot.nextVisitMedia[entryIndex].value;
        for (let fileIndex = 0; fileIndex < savedFiles.length; fileIndex += 1) {
          if (!await cloudBlobBytesEqual(savedFiles[fileIndex]?.blob, originalFiles[fileIndex]?.blob)) {
            mediaBytesMatch = false;
            break;
          }
        }
      }
    }
    let organizerFilesMatch = Array.isArray(saved?.organizerFiles) &&
      saved.organizerFiles.length === snapshot.organizerFiles.length &&
      saved.organizerFiles.every((entry, index) => {
        const original = snapshot.organizerFiles[index];
        return String(entry.key) === String(original.key) &&
          entry.value?.name === original.value?.name &&
          entry.value?.type === original.value?.type &&
          entry.value?.size === original.value?.size;
      });
    if (organizerFilesMatch) {
      for (let index = 0; index < saved.organizerFiles.length; index += 1) {
        if (!await cloudBlobBytesEqual(saved.organizerFiles[index].value, snapshot.organizerFiles[index].value)) {
          organizerFilesMatch = false;
          break;
        }
      }
    }
    if (!saved || JSON.stringify(saved.events) !== JSON.stringify(snapshot.events) ||
        JSON.stringify(saved.elderFiles) !== JSON.stringify(snapshot.elderFiles) ||
        JSON.stringify(saved.organizerRows) !== JSON.stringify(snapshot.organizerRows) ||
        !organizerFilesMatch || !mediaBytesMatch) {
      throw new Error('La verificación del respaldo no coincide con los datos originales.');
    }
    return key;
  } finally { db.close(); }
}

function cloudOpenNextVisitDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('mi_agenda_next_visit_media_v1', 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains('media')) request.result.createObjectStore('media'); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('No se pudo abrir el almacenamiento de Próxima visita.'));
  });
}

(() => {
  if (!Array.isArray(events) || typeof save !== 'function') {
    console.error('Agenda sync bridge could not find the existing event store.');
    return;
  }
  window.agendaSyncBridge = Object.freeze({
    readEvents() { return events.map((event) => structuredClone(event)); },
    readOrganizerRows() { return cloudReadOrganizerRows(); },
    replaceOrganizerRows(nextRows) { return cloudWriteOrganizerRows(nextRows); },
    async clearConfirmedOrganizerTests(recordKeys) {
      const allowed = new Set(["mo_1797147459103_2crkcf","mo_1797148880194_srn8nu","mo_1797189109598_fr0dpc","mo_1797189110816_pw7ej2"]);
      if (!Array.isArray(recordKeys) || recordKeys.length !== allowed.size ||
          new Set(recordKeys.map(String)).size !== allowed.size ||
          recordKeys.some((key) => !allowed.has(String(key)))) {
        throw new Error('La lista de limpieza no coincide con los cuatro registros de prueba autorizados.');
      }
      const currentRows = cloudReadOrganizerRows();
      const matching = currentRows.filter((row) => allowed.has(String(row?.id)));
      const db = await cloudOpenOrganizerDb();
      try {
        const existingFileKeys = await new Promise((resolve, reject) => {
          const tx = db.transaction('attachments', 'readonly');
          const request = tx.objectStore('attachments').getAllKeys();
          request.onsuccess = () => resolve((request.result || []).filter((key) => allowed.has(String(key))));
          request.onerror = () => reject(request.error || new Error('No se pudieron revisar los adjuntos de prueba.'));
        });
        if (!matching.length && !existingFileKeys.length) {
          return { removedRows: 0, removedFiles: 0, backup: null };
        }
        const backup = await window.agendaSyncBridge.backupEvents();
        const nextRows = currentRows.filter((row) => !allowed.has(String(row?.id)));
        cloudWriteOrganizerRows(nextRows);
        try {
          await new Promise((resolve, reject) => {
            const tx = db.transaction('attachments', 'readwrite');
            const store = tx.objectStore('attachments');
            for (const key of existingFileKeys) store.delete(key);
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error || new Error('No se pudieron retirar los adjuntos de prueba.'));
            tx.onabort = () => reject(tx.error || new Error('Se canceló la limpieza de adjuntos.'));
          });
          const verification = await new Promise((resolve, reject) => {
            const tx = db.transaction('attachments', 'readonly');
            const request = tx.objectStore('attachments').getAllKeys();
            request.onsuccess = () => resolve((request.result || []).filter((key) => allowed.has(String(key))));
            request.onerror = () => reject(request.error || new Error('No se pudo verificar la limpieza de adjuntos.'));
          });
          if (verification.length) throw new Error('Quedaron adjuntos locales de los registros de prueba.');
          const verifiedRows = cloudReadOrganizerRows();
          if (verifiedRows.some((row) => allowed.has(String(row?.id)))) {
            throw new Error('La verificación detectó registros de prueba todavía presentes.');
          }
          return { removedRows: matching.length, removedFiles: existingFileKeys.length, backup };
        } catch (error) {
          cloudWriteOrganizerRows(currentRows);
          throw error;
        }
      } finally { db.close(); }
    },
    async backupEvents() {
      const eventSnapshot = events.map((event) => structuredClone(event));
      const elderFiles = [];
      for (const event of eventSnapshot) {
        if (event.type === 'Reunión de ancianos') {
          const files = await elderFilesGet(event.id);
          elderFiles.push({ recordKey: String(event.id), files: structuredClone(files || []) });
        }
      }
      const nextVisitMedia = await cloudReadAllMedia();
      const organizerRows = cloudReadOrganizerRows();
      const organizerFiles = await cloudReadOrganizerFiles();
      const snapshot = {
        savedAt: new Date().toISOString(),
        events: eventSnapshot,
        elderFiles,
        nextVisitMedia,
        organizerRows,
        organizerFiles
      };
      try {
        return await cloudWriteAndVerifyBackup(snapshot);
      } catch (error) {
        throw new Error('No se pudo crear y verificar el respaldo completo de Agenda y adjuntos; no se aplicaron cambios. ' + String(error?.message || error));
      }
    },
    replaceEvents(nextEvents) {
      if (!Array.isArray(nextEvents)) throw new TypeError('Events must be an array.');
      const previous = events;
      events = nextEvents.map((event) => structuredClone(event));
      if (!save()) { events = previous; throw new Error('No se pudieron guardar los cambios locales.'); }
      if (typeof renderAgenda === 'function') renderAgenda();
      if (typeof renderUpcoming === 'function') renderUpcoming();
      return true;
    },
    async readLocalAttachments(moduleKey, recordKey) {
      if (moduleKey === 'mi_organizer') {
        const row = cloudReadOrganizerRows().find((item) => String(item.id) === String(recordKey));
        if (!row || !row.fileName) return [];
        const file = await cloudGetOrganizerFile(recordKey);
        if (!file) return [];
        return [{ attachmentKey: 'default', index: 0, file: cloudAsFile(file, file.name || row.fileName, file.type, file.lastModified) }];
      }
      const event = events.find((item) => String(item.id) === String(recordKey));
      if (!event) throw new Error('No existe el registro local asociado al adjunto: ' + recordKey);
      if (moduleKey === 'agenda') {
        if (event.type !== 'Reunión de ancianos') return [];
        const stored = await elderFilesGet(recordKey);
        const legacy = Array.isArray(event.elderFiles) ? event.elderFiles.filter((item) => item && item.data) : [];
        // Keep both stores intact here. The content-based stable file ID in
        // attachment-sync.mjs deduplicates identical files without collapsing
        // different files that happen to share name, MIME type, and size.
        stored.push(...legacy);
        return stored.map((item, index) => {
          const blob = item.data ? cloudDataUrlToBlob(item.data, item.type) : item.blob;
          if (!(blob instanceof Blob)) throw new Error('No se pudo leer el adjunto local ' + (item.name || index + 1));
          return {
            attachmentKey: 'default', index,
            file: cloudAsFile(blob, item.name, item.type, item.lastModified)
          };
        });
      }
      if (moduleKey !== 'next_visit' || event.type !== 'Próxima visita') return [];
      const db = await cloudOpenNextVisitDb();
      try {
        const entries = await new Promise((resolve, reject) => {
          const tx = db.transaction('media', 'readonly');
          const store = tx.objectStore('media');
          const keysRequest = store.getAllKeys();
          const valuesRequest = store.getAll();
          tx.oncomplete = () => {
            const prefix = String(recordKey) + '|';
            const rows = [];
            (keysRequest.result || []).forEach((key, keyIndex) => {
              if (!String(key).startsWith(prefix)) return;
              const slot = String(key).slice(prefix.length);
              (valuesRequest.result?.[keyIndex] || []).forEach((item, index) => {
                if (item?.blob instanceof Blob) rows.push({
                  attachmentKey: slot, index,
                  file: cloudAsFile(item.blob, item.name, item.type, item.lastModified)
                });
              });
            });
            resolve(rows);
          };
          tx.onerror = () => reject(tx.error || new Error('No se pudieron leer los archivos de Próxima visita.'));
          tx.onabort = () => reject(tx.error || new Error('Se canceló la lectura de archivos de Próxima visita.'));
        });
        return entries;
      } finally { db.close(); }
    },
    async saveRemoteAttachment(moduleKey, recordKey, attachment) {
      if (moduleKey === 'mi_organizer') {
        const rows = cloudReadOrganizerRows();
        const row = rows.find((item) => String(item.id) === String(recordKey));
        if (!row) throw new Error('No existe el pendiente local asociado al archivo remoto.');
        const current = await cloudGetOrganizerFile(recordKey);
        if (current) return true;
        const file = cloudAsFile(attachment.blob, attachment.name, attachment.type, attachment.lastModified);
        await cloudPutOrganizerFile(recordKey, file);
        row.fileName = file.name;
        cloudWriteOrganizerRows(rows);
        return true;
      }
      const event = events.find((item) => String(item.id) === String(recordKey));
      if (!event) throw new Error('No existe el registro local asociado al archivo remoto.');
      const file = cloudAsFile(attachment.blob, attachment.name, attachment.type, attachment.lastModified);
      if (moduleKey === 'agenda' && event.type === 'Reunión de ancianos') {
        const current = await elderFilesGet(recordKey);
        const data = await cloudBlobToDataUrl(file);
        current.push({ name: file.name, type: file.type, size: file.size, data });
        await elderFilesPut(recordKey, current);
        event.elderFiles = current.map((item) => ({ name: item.name, type: item.type, size: item.size }));
        if (!save()) throw new Error('El archivo se guardó, pero no se pudieron actualizar sus datos locales.');
        return true;
      }
      if (moduleKey === 'next_visit' && event.type === 'Próxima visita') {
        const slot = String(attachment.attachmentKey || '');
        if (!/^[A-Za-z0-9_-]{1,120}$/.test(slot)) throw new Error('El apartado del archivo remoto no es válido.');
        const current = await nvGetMedia(recordKey, slot);
        await nvPutMedia(recordKey, slot, [...current.map((item) => item.blob).filter(Boolean), file]);
        return true;
      }
      throw new Error('El módulo no admite este tipo de adjunto.');
    }
  });
})();
