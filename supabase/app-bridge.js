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
    backupEvents() {
      const snapshot = JSON.stringify({ savedAt: new Date().toISOString(), events });
      try {
        localStorage.setItem(CLOUD_SYNC_BACKUP_KEY, snapshot);
        if (localStorage.getItem(CLOUD_SYNC_BACKUP_KEY) !== snapshot) {
          throw new Error('No se pudo verificar la copia de seguridad.');
        }
        return CLOUD_SYNC_BACKUP_KEY;
      } catch (error) {
        throw new Error('No se pudo crear una copia de seguridad local; no se aplicaron cambios. ' + String(error?.message || error));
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
      const event = events.find((item) => String(item.id) === String(recordKey));
      if (!event) throw new Error('No existe el registro local asociado al adjunto: ' + recordKey);
      if (moduleKey === 'agenda') {
        if (event.type !== 'Reunión de ancianos') return [];
        let stored = await elderFilesGet(recordKey);
        const legacy = Array.isArray(event.elderFiles) ? event.elderFiles.filter((item) => item && item.data) : [];
        const signatures = new Set(stored.map((item) => [item.name || '', item.type || '', item.size || ''].join('|')));
        for (const item of legacy) {
          const signature = [item.name || '', item.type || '', item.size || ''].join('|');
          if (!signatures.has(signature)) { signatures.add(signature); stored.push(item); }
        }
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
      const event = events.find((item) => String(item.id) === String(recordKey));
      if (!event) throw new Error('No existe el registro local asociado al archivo remoto.');
      const file = cloudAsFile(attachment.blob, attachment.name, attachment.type, attachment.lastModified);
      if (moduleKey === 'agenda' && event.type === 'Reunión de ancianos') {
        const current = await elderFilesGet(recordKey);
        if (current.some((item) => item.name === file.name && item.size === file.size && item.type === file.type)) return false;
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
        if (current.some((item) => item.name === file.name && item.size === file.size && item.type === file.type)) return false;
        await nvPutMedia(recordKey, slot, [...current.map((item) => item.blob).filter(Boolean), file]);
        return true;
      }
      throw new Error('El módulo no admite este tipo de adjunto.');
    }
  });
})();
