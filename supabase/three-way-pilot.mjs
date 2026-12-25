import { createSyncBaselineStore, createIndexedDbSyncBaselineStorage } from './sync-baseline.mjs';
import { createLocalRecordAdapters } from './local-record-adapters.mjs';
import { createThreeWaySync } from './three-way-sync.mjs';

const MODULES = [
  ['agenda', 'Agenda'],
  ['next_visit', 'Próxima visita'],
  ['mi_organizer', 'Mi Organizador']
];

// One explicitly identified, attachment-free test record. The pilot may copy
// this record to the current device only; it never writes to the cloud.
const TEST_RECORD_ID = 'mo_1797403578948_laf9ce';
const TEST_RECORD_TASK = 'PRUEBA SINCRONIZACIÓN 01.';

/**
 * Opt-in pilot diagnostics. It is intentionally separate from normal sync:
 * no timers, no automatic reconciliation, and no delete/apply button.
 */
export async function mountThreeWayPilot({ adapter, attachmentStorage, organizationId, bridge }) {
  if (new URLSearchParams(window.location.search).get('threeWayPilot') !== '1') return null;
  const host = document.querySelector('#configPanel');
  if (!host) throw new Error('No se encontró Configuración para mostrar la prueba de sincronización.');

  const root = document.createElement('section');
  root.id = 'threeWayPilot';
  root.style.cssText = 'margin:14px 0;padding:15px;border:1px solid #d8e2ee;border-radius:16px;background:#fff;box-shadow:0 4px 14px #17203310';
  root.innerHTML = `
    <h3 style="margin:0 0 6px;color:#17345f">🧪 Prueba controlada entre dispositivos</h3>
    <p style="margin:5px 0 10px;color:#66758a;font-size:13px;line-height:1.45">
      Diagnóstico independiente para Agenda, Próxima visita y Mi Organizador.
      No sincroniza automáticamente ni modifica la nube. Las recuperaciones locales requieren una acción explícita y respaldo verificado.
      Las eliminaciones permanecen bloqueadas.
    </p>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button id="threeWayCheck" type="button" style="border:0;border-radius:9px;padding:10px 13px;background:#174f91;color:#fff;font-weight:700">Comprobar preparación</button>
      <button id="threeWayPreview" type="button" disabled style="border:0;border-radius:9px;padding:10px 13px;background:#365d48;color:#fff;font-weight:700">Revisar diferencias</button>
    </div>
    <div id="threeWayStatus" role="status" style="margin-top:10px;padding:10px;border-radius:9px;background:#f3f6fb;font-size:13px;white-space:pre-wrap">Modo de prueba desactivado hasta que solicites esta dirección especial.</div>
    <div id="threeWayModules" style="display:grid;gap:9px;margin-top:10px"></div>
    <p style="margin:10px 0 0;color:#7b8796;font-size:12px">Las acciones de recuperación solo agregan registros y adjuntos verificados a este dispositivo, después de crear un respaldo. La nube no se modifica y las eliminaciones permanecen bloqueadas.</p>
  `;
  const existing = host.querySelector('#agendaCloudSync');
  if (existing?.parentNode) existing.parentNode.insertBefore(root, existing.nextSibling);
  else host.append(root);

  const status = root.querySelector('#threeWayStatus');
  const modulesHost = root.querySelector('#threeWayModules');
  const checkButton = root.querySelector('#threeWayCheck');
  const previewButton = root.querySelector('#threeWayPreview');
  const attachmentButton = document.createElement('button');
  attachmentButton.type = 'button';
  attachmentButton.textContent = 'Verificar adjuntos de los 2 registros pendientes';
  attachmentButton.style.cssText = 'border:0;border-radius:9px;padding:10px 13px;background:#67518b;color:#fff;font-weight:700;margin-top:9px';
  const recoveryButton = document.createElement('button');
  recoveryButton.type = 'button';
  recoveryButton.textContent = 'Recuperar los 2 registros y sus adjuntos en este dispositivo';
  recoveryButton.style.cssText = 'border:0;border-radius:9px;padding:10px 13px;background:#174f91;color:#fff;font-weight:700;margin:9px 0 0';
  root.querySelector('div').append(attachmentButton, recoveryButton);
  let coordinator = null;
  let localAdapters = null;
  let checking = false;

  function say(message) { status.textContent = message; }

  async function downloadSingleTestRecord(button, detail) {
    if (!localAdapters) return;
    button.disabled = true;
    say('Verificando el registro de prueba autorizado. Solo se copiará a este dispositivo; la nube no se modificará…');
    try {
      const remoteRows = await adapter.pullModule('mi_organizer', { limit: 1000 });
      const remote = remoteRows.find((row) => String(row.record_key) === TEST_RECORD_ID);
      if (!remote || remote.data?.task !== TEST_RECORD_TASK ||
          remote.data?.id !== TEST_RECORD_ID || remote.data?.fileName) {
        throw new Error('El registro remoto no coincide exactamente con la prueba sin adjuntos autorizada.');
      }
      const currentRows = await localAdapters.readLocal('mi_organizer');
      const existing = currentRows.find((row) => String(row.id) === TEST_RECORD_ID);
      if (existing) {
        if (JSON.stringify(existing) !== JSON.stringify(remote.data)) {
          throw new Error('Ya existe un registro local con ese identificador y contenido diferente. No se sobrescribió.');
        }
        detail.textContent = 'El registro de prueba ya está presente y coincide con la nube.';
        say('La prueba ya estaba descargada en este dispositivo. No se realizó ninguna escritura.');
        return;
      }
      // backupEvents() creates and verifies a complete snapshot including
      // Mi Organizador rows and its local attachment store before any write.
      await localAdapters.backupLocal('mi_organizer');
      await localAdapters.writeLocalRecord('mi_organizer', TEST_RECORD_ID,
        structuredClone(remote.data), { mode: 'create' });
      const verifiedRows = await localAdapters.readLocal('mi_organizer');
      const verified = verifiedRows.find((row) => String(row.id) === TEST_RECORD_ID);
      if (!verified || JSON.stringify(verified) !== JSON.stringify(remote.data)) {
        throw new Error('La lectura posterior no coincide. Se detuvo la prueba para revisión.');
      }
      detail.textContent = 'Registro de prueba descargado y verificado en este dispositivo.';
      say('Transferencia local verificada: PRUEBA SINCRONIZACIÓN 01. La nube no fue modificada y no se transfirieron ni eliminaron adjuntos.');
    } catch (error) {
      button.disabled = false;
      say('La transferencia controlada se detuvo: ' + String(error?.message || error) + '. No se modificó la nube.');
    }
  }
  function renderModuleState(key, label, baseline) {
    const card = document.createElement('div');
    card.style.cssText = 'padding:11px;border:1px solid #e1e8f0;border-radius:11px';
    const title = document.createElement('strong');
    title.textContent = label;
    title.style.cssText = 'display:block;color:#17345f;margin-bottom:5px';
    const detail = document.createElement('div');
    detail.style.cssText = 'font-size:13px;color:#66758a;margin-bottom:8px';
    detail.textContent = baseline
      ? 'Referencia local verificada · revisión ' + baseline.revision + ' · ' + baseline.records.length + ' registros'
      : 'Todavía no existe una referencia común en este dispositivo.';
    card.append(title, detail);
    if (key === 'mi_organizer') {
      const testButton = document.createElement('button');
      testButton.type = 'button';
      testButton.textContent = 'Transferir solo PRUEBA 01 a este dispositivo';
      testButton.style.cssText = 'border:0;border-radius:8px;padding:8px 10px;background:#edf2f8;color:#24476c;font-weight:700;margin-top:6px';
      testButton.addEventListener('click', () => downloadSingleTestRecord(testButton, detail));
      card.append(testButton);
    }
    if (!baseline) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Establecer referencia segura';
      button.style.cssText = 'border:0;border-radius:8px;padding:8px 10px;background:#edf2f8;color:#24476c;font-weight:700';
      button.addEventListener('click', async () => {
        button.disabled = true;
        say('Comparando ' + label + ' en este dispositivo y en la nube. No se combinarán datos diferentes…');
        try {
          const result = await coordinator.initializeBaseline(key);
          detail.textContent = 'Referencia verificada · revisión ' + result.revision + ' · ' + result.records + ' registros';
          button.remove();
          say(label + ': referencia inicial guardada en este dispositivo. Repite la comprobación en el otro dispositivo con los mismos datos.');
        } catch (error) {
          button.disabled = false;
          say(label + ': no se estableció la referencia. ' + String(error?.message || error) +
            ' No se modificaron registros de Agenda ni de la nube.');
        }
      });
      card.append(button);
    }
    modulesHost.append(card);
  }

  recoveryButton.addEventListener('click', async () => {
    recoveryButton.disabled = true;
    attachmentButton.disabled = true;
    say('Preparando recuperación segura. Primero se comprobarán los dos registros y sus archivos; todavía no se guardará nada…');
    const targets = [
      { id: 'mo_1797405364820_dviz6z', title: 'Prueba de sincronización desde iPad.' },
      { id: 'mo_1797470064216_a096jd', title: 'PRUEBA SINCRONIZACIÓN EDITAR-ELIMINAR' }
    ];
    try {
      const missingServices = [];
      if (!localAdapters) missingServices.push('adaptadores locales: pulsa primero «Comprobar preparación» y espera a que termine correctamente');
      if (!attachmentStorage || typeof attachmentStorage.list !== 'function') missingServices.push('consulta de metadatos de adjuntos');
      if (!attachmentStorage || typeof attachmentStorage.download !== 'function') missingServices.push('descarga de adjuntos');
      if (!bridge) missingServices.push('puente local de la aplicación');
      if (bridge && typeof bridge.readLocalAttachments !== 'function') missingServices.push('lectura de adjuntos guardados en este dispositivo');
      if (bridge && typeof bridge.saveRemoteAttachment !== 'function') missingServices.push('guardado de adjuntos en este dispositivo');
      if (missingServices.length) {
        throw new Error('Faltan estos servicios: ' + missingServices.join('; ') + '. No se inició ninguna escritura local.');
      }
      const remoteRows = await adapter.pullModule('mi_organizer', { limit: 1000 });
      const localRows = await localAdapters.readLocal('mi_organizer');
      const prepared = [];
      for (const target of targets) {
        const remote = remoteRows.find((row) => String(row.record_key) === target.id);
        if (!remote || !remote.data || typeof remote.data !== 'object' ||
            (remote.data.id != null && String(remote.data.id) !== target.id) ||
            String(remote.data.task || remote.data.title || '') !== target.title) {
          throw new Error('El registro remoto ' + target.id + ' no coincide con el registro de prueba autorizado.');
        }
        // Some older Mi Organizador records were stored without an id inside
        // data; record_key is the authoritative primary key for that row.
        // Normalize only the local copy and never write this normalization to cloud.
        const remoteData = { ...remote.data, id: target.id };
        const existing = localRows.find((row) => String(row.id) === target.id);
        if (existing && JSON.stringify(existing) !== JSON.stringify(remoteData)) {
          throw new Error('El registro ' + target.id + ' ya existe localmente con datos diferentes. No se sobrescribió.');
        }
        const metadata = await attachmentStorage.list({ moduleKey: 'mi_organizer', recordKey: target.id });
        if (!Array.isArray(metadata) || !metadata.length) {
          throw new Error('No se encontró el adjunto remoto del registro ' + target.id + '.');
        }
        const localFiles = await bridge.readLocalAttachments('mi_organizer', target.id);
        if (!Array.isArray(localFiles)) throw new Error('No se pudieron revisar los adjuntos locales de ' + target.id + '.');
        const downloads = [];
        for (const item of metadata) {
          const blob = await attachmentStorage.download({
            moduleKey: 'mi_organizer', recordKey: target.id, attachment: item
          });
          if (!(blob instanceof Blob) || blob.size !== Number(item.size_bytes)) {
            throw new Error('No coincide el tamaño del adjunto ' + (item.file_name || 'archivo') + ' de ' + target.id + '.');
          }
          if (item.mime_type && blob.type && item.mime_type !== blob.type) {
            throw new Error('No coincide el tipo de archivo ' + (item.file_name || 'archivo') + ' de ' + target.id + '.');
          }
          if (String(item.file_id || '').startsWith('f_')) {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
            const hex = (value) => Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('');
            const cleanName = String(item.file_name || 'archivo').trim().split(/[\\/]/).pop()
              .replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 180) || 'attachment';
            const mime = item.mime_type || 'application/octet-stream';
            const seed = ['mi_organizer', target.id, item.attachment_key || 'default',
              cleanName, mime, blob.size, hex(digest)].join('|');
            const expected = 'f_' + hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed)))).slice(0, 56);
            if (expected !== item.file_id) throw new Error('Falló la integridad SHA-256 del adjunto ' + (item.file_name || 'archivo') + '.');
          }
          const localMatch = localFiles.find((entry) =>
            (entry.attachmentKey || 'default') === (item.attachment_key || 'default') &&
            entry.file?.name === (item.file_name || 'archivo'));
          if (localMatch) {
            const localBlob = localMatch.file;
            if (!(localBlob instanceof Blob) || localBlob.size !== blob.size || localBlob.type !== blob.type) {
              throw new Error('Ya existe un adjunto local diferente para ' + target.id + '. No se sobrescribió.');
            }
            const [a, b] = await Promise.all([localBlob.arrayBuffer(), blob.arrayBuffer()]);
            const left = new Uint8Array(a), right = new Uint8Array(b);
            if (left.length !== right.length || left.some((byte, index) => byte !== right[index])) {
              throw new Error('El contenido del adjunto local no coincide para ' + target.id + '. No se sobrescribió.');
            }
          }
          downloads.push({ item, blob, alreadyLocal: Boolean(localMatch) });
        }
        prepared.push({ target, data: remoteData, alreadyLocal: Boolean(existing), downloads });
      }

      // A complete verified snapshot is mandatory before the first local write.
      const backup = await localAdapters.backupLocal('mi_organizer');
      const backupVerified = typeof backup === 'string' && backup.length > 0;
      if (!backupVerified) throw new Error('No se confirmó el respaldo local completo. No se inició la recuperación.');
      let recordsAdded = 0, filesAdded = 0;
      for (const entry of prepared) {
        if (!entry.alreadyLocal) {
          await localAdapters.writeLocalRecord('mi_organizer', entry.target.id,
            structuredClone(entry.data), { mode: 'create' });
          recordsAdded += 1;
        }
        for (const download of entry.downloads) {
          if (download.alreadyLocal) continue;
          await bridge.saveRemoteAttachment('mi_organizer', entry.target.id, {
            attachmentKey: download.item.attachment_key || 'default',
            fileId: download.item.file_id,
            name: download.item.file_name,
            type: download.item.mime_type,
            size: download.item.size_bytes,
            lastModified: download.item.last_modified,
            blob: download.blob
          });
          filesAdded += 1;
        }
      }

      const finalRows = await localAdapters.readLocal('mi_organizer');
      for (const entry of prepared) {
        const verifiedRow = finalRows.find((row) => String(row.id) === entry.target.id);
        if (!verifiedRow || JSON.stringify(verifiedRow) !== JSON.stringify(entry.data)) {
          throw new Error('La verificación local del registro ' + entry.target.id + ' no coincide.');
        }
        const verifiedFiles = await bridge.readLocalAttachments('mi_organizer', entry.target.id);
        for (const download of entry.downloads) {
          const found = verifiedFiles.find((file) =>
            (file.attachmentKey || 'default') === (download.item.attachment_key || 'default') &&
            file.file?.name === (download.item.file_name || 'archivo'));
          if (!found || found.file.size !== download.blob.size || found.file.type !== download.blob.type) {
            throw new Error('No se pudo verificar el adjunto guardado ' + (download.item.file_name || 'archivo') + '.');
          }
          const [a, b] = await Promise.all([found.file.arrayBuffer(), download.blob.arrayBuffer()]);
          const left = new Uint8Array(a), right = new Uint8Array(b);
          if (left.length !== right.length || left.some((byte, index) => byte !== right[index])) {
            throw new Error('El adjunto guardado no coincide byte por byte: ' + (download.item.file_name || 'archivo') + '.');
          }
        }
      }
      say('Recuperación local verificada. Registros agregados: ' + recordsAdded +
        '. Adjuntos guardados y verificados: ' + filesAdded +
        '. Respaldo local: ' + backup +
        '. La nube no fue modificada y no se eliminó información.');
      recoveryButton.textContent = 'Recuperación verificada';
    } catch (error) {
      say('La recuperación se detuvo: ' + String(error?.message || error) +
        '. La nube no fue modificada. Si el proceso alcanzó alguna escritura local, conserva el respaldo indicado en la pantalla y no repitas la operación hasta revisar el resultado.');
    } finally {
      recoveryButton.disabled = false;
      attachmentButton.disabled = false;
    }
  });

  attachmentButton.addEventListener('click', async () => {
    attachmentButton.disabled = true;
    say('Consultando metadatos y descargando temporalmente los adjuntos desde la nube para verificar su integridad. No se guardarán en este dispositivo…');
    try {
      if (!attachmentStorage || typeof attachmentStorage.list !== 'function' ||
          typeof attachmentStorage.download !== 'function') {
        throw new Error('El servicio seguro de adjuntos no está disponible.');
      }
      const targets = [
        { id: 'mo_1797405364820_dviz6z', title: 'Prueba de sincronización desde iPad.' },
        { id: 'mo_1797470064216_a096jd', title: 'PRUEBA SINCRONIZACIÓN EDITAR-ELIMINAR' }
      ];
      const report = [];
      for (const target of targets) {
        const metadata = await attachmentStorage.list({ moduleKey: 'mi_organizer', recordKey: target.id });
        if (!Array.isArray(metadata) || !metadata.length) {
          report.push({ title: target.title, id: target.id, message: 'No se encontró metadata accesible en la nube.' });
          continue;
        }
        const files = [];
        for (const item of metadata) {
          const blob = await attachmentStorage.download({
            moduleKey: 'mi_organizer', recordKey: target.id, attachment: item
          });
          if (!(blob instanceof Blob) || blob.size !== Number(item.size_bytes)) {
            throw new Error(target.id + ': el tamaño descargado no coincide con los metadatos del adjunto ' + (item.file_name || 'archivo') + '.');
          }
          if (item.mime_type && blob.type && item.mime_type !== blob.type) {
            throw new Error(target.id + ': el tipo MIME descargado no coincide para ' + (item.file_name || 'archivo') + '.');
          }
          if (String(item.file_id || '').startsWith('f_')) {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
            const hex = (value) => Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('');
            const cleanName = String(item.file_name || 'archivo').trim().split(/[\\/]/).pop()
              .replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 180) || 'attachment';
            const mime = item.mime_type || 'application/octet-stream';
            const seed = ['mi_organizer', target.id, item.attachment_key || 'default',
              cleanName, mime, blob.size, hex(digest)].join('|');
            const expected = 'f_' + hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed)))).slice(0, 56);
            if (expected !== item.file_id) throw new Error(target.id + ': falló la huella SHA-256 de ' + (item.file_name || 'archivo') + '.');
          }
          files.push({
            name: String(item.file_name || 'archivo'),
            type: String(item.mime_type || blob.type || 'desconocido'),
            size: blob.size,
            integrity: String(item.file_id || '').startsWith('f_') ? 'Tamaño y SHA-256 verificados' : 'Tamaño verificado; ID heredado sin huella SHA-256'
          });
        }
        report.push({ title: target.title, id: target.id, files });
      }
      const heading = document.createElement('h4');
      heading.textContent = 'Verificación de adjuntos en la nube';
      heading.style.cssText = 'margin:14px 0 8px;color:#17345f;font-size:15px';
      modulesHost.append(heading);
      for (const item of report) {
        const card = document.createElement('div');
        card.style.cssText = 'margin:8px 0;padding:11px;border:1px solid #dbe5ee;border-radius:11px;background:#fff';
        const title = document.createElement('strong');
        title.textContent = item.title;
        title.style.cssText = 'display:block;color:#17345f;margin-bottom:5px';
        const id = document.createElement('div');
        id.textContent = 'ID: ' + item.id;
        id.style.cssText = 'font-size:12px;color:#778397;overflow-wrap:anywhere';
        card.append(title, id);
        if (!item.files?.length) {
          const missing = document.createElement('p');
          missing.textContent = item.message || 'No hay adjuntos disponibles.';
          card.append(missing);
        } else {
          for (const file of item.files) {
            const detail = document.createElement('p');
            detail.style.cssText = 'font-size:13px;color:#52647a;margin:7px 0 0;overflow-wrap:anywhere';
            detail.textContent = file.name + '\\n' + file.type + ' · ' + file.size + ' bytes\\n' + file.integrity;
            card.append(detail);
          }
        }
        modulesHost.append(card);
      }
      say('Verificación terminada. Los archivos se descargaron solo en memoria para comprobarlos; no se guardó ningún adjunto local ni se modificó la nube.');
    } catch (error) {
      say('La verificación de adjuntos se detuvo: ' + String(error?.message || error) + '. No se guardaron archivos en este dispositivo ni se modificó la nube.');
    } finally {
      attachmentButton.disabled = false;
    }
  });

  checkButton.addEventListener('click', async () => {
    if (checking) return;
    checking = true;
    checkButton.disabled = true;
    previewButton.disabled = true;
    modulesHost.replaceChildren();
    coordinator = null;
    say('Comprobando que las tres tablas de eliminaciones se puedan consultar…');
    try {
      // This read-only probe confirms the tombstone migration is present and
      // the account can read its own organization-scoped rows.
      for (const [key, label] of MODULES) {
        await adapter.pullTombstones(key, { limit: 1000 });
        await adapter.pullModule(key, { limit: 1000 });
        say('Estructura disponible: ' + label + '.');
      }
      localAdapters = createLocalRecordAdapters({ bridge });
      const baselineStore = createSyncBaselineStore({
        storage: createIndexedDbSyncBaselineStorage()
      });
      coordinator = createThreeWaySync({
        adapter,
        moduleKeys: MODULES.map(([key]) => key),
        baselineStore,
        organizationId,
        readLocal: localAdapters.readLocal,
        writeLocalRecord: localAdapters.writeLocalRecord,
        removeLocalRecord: localAdapters.removeLocalRecord,
        backupLocal: localAdapters.backupLocal,
        tombstonesEnabled: true,
        allowDeletes: false
      });
      for (const [key, label] of MODULES) {
        const baseline = await baselineStore.load(organizationId, key);
        renderModuleState(key, label, baseline);
      }
      previewButton.disabled = false;
      say('Preparación completada. La consulta fue de solo lectura. Si falta una referencia en algún módulo, establécela únicamente cuando ambos lados tengan exactamente los mismos registros.');
    } catch (error) {
      say('La prueba no está lista: ' + String(error?.message || error) +
        '. No se activó la sincronización de tres vías ni se modificaron registros. Revisa las migraciones y permisos del entorno de prueba.');
    } finally {
      checking = false;
      checkButton.disabled = false;
    }
  });

  previewButton.addEventListener('click', async () => {
    if (!coordinator) return;
    previewButton.disabled = true;
    say('Comparando el estado de los tres módulos…');
    try {
      const report = await coordinator.preview();
      const lines = report.modules.map(({ moduleKey, plan }) => {
        const label = MODULES.find(([key]) => key === moduleKey)?.[1] || moduleKey;
        const counts = plan.counts;
        return label + ': ' +
          counts.createCloud + ' nuevos locales para nube · ' +
          counts.createLocal + ' nuevos de nube para este dispositivo · ' +
          counts.updateCloud + ' modificaciones hacia nube · ' +
          counts.updateLocal + ' modificaciones hacia dispositivo · ' +
          counts.conflicts + ' conflictos · ' +
          counts.deleteCloud + ' eliminaciones pendientes en nube · ' +
          counts.deleteLocal + ' eliminaciones pendientes locales';
      });
      say((report.safeToApply ? 'No se detectaron conflictos.' : 'Se detectaron conflictos; no se debe aplicar ningún cambio.') +
        '\n' + lines.join('\n') +
        '\n\nEsta pantalla solo genera una vista previa. No se ejecutó ninguna operación de escritura.');

      // Show identifying details for cloud-only Mi Organizador rows without
      // exposing attachment contents or performing any transfer.
      const organizerPlan = report.modules.find((item) => item.moduleKey === 'mi_organizer')?.plan;
      const cloudOnlyRows = organizerPlan?.actions?.createLocal || [];
      if (cloudOnlyRows.length) {
        const heading = document.createElement('h4');
        heading.textContent = 'Registros de Mi Organizador que faltan en este dispositivo';
        heading.style.cssText = 'margin:14px 0 8px;color:#17345f;font-size:15px';
        modulesHost.append(heading);
        for (const action of cloudOnlyRows) {
          const data = action.data && typeof action.data === 'object' ? action.data : {};
          const card = document.createElement('div');
          card.style.cssText = 'margin:8px 0;padding:11px;border:1px solid #dbe5ee;border-radius:11px;background:#fff';
          const title = document.createElement('strong');
          title.textContent = String(data.task || data.title || data.name || 'Registro sin título');
          title.style.cssText = 'display:block;color:#17345f;margin-bottom:5px';
          const id = document.createElement('div');
          id.textContent = 'ID: ' + String(action.id);
          id.style.cssText = 'font-size:12px;color:#778397;overflow-wrap:anywhere';
          const details = document.createElement('div');
          details.style.cssText = 'font-size:13px;color:#52647a;margin-top:6px;white-space:pre-wrap';
          const fields = [];
          if (data.date || data.fecha) fields.push('Fecha: ' + String(data.date || data.fecha));
          if (data.status || data.estado) fields.push('Estado: ' + String(data.status || data.estado));
          if (data.notes || data.note || data.notas) fields.push('Notas: ' + String(data.notes || data.note || data.notas));
          const hasAttachment = Boolean(data.fileName || data.file_name || data.attachment ||
            (Array.isArray(data.attachments) && data.attachments.length) ||
            (Array.isArray(data.files) && data.files.length));
          fields.push('Adjunto: ' + (hasAttachment ? 'Sí, hay referencia de archivo' : 'No se detectó archivo en los datos del registro'));
          details.textContent = fields.join('\n');
          card.append(title, id, details);
          modulesHost.append(card);
        }
      } else {
        const organizerHeading = document.createElement('p');
        organizerHeading.textContent = 'Mi Organizador: no hay registros pendientes de descarga.';
        modulesHost.append(organizerHeading);
      }
    } catch (error) {
      say('No se pudo completar la vista previa: ' + String(error?.message || error));
    } finally {
      previewButton.disabled = false;
    }
  });

  return root;
}
