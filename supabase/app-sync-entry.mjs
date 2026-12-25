import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './public-config.mjs';
import { createAgendaSyncAdapter } from './adapter.js';
import { createSafeModuleSync } from './module-sync.mjs';
import { createAttachmentStorage } from './attachments.mjs';
import { createAttachmentSync } from './attachment-sync.mjs';
import { partitionAgendaEvents, appendModuleRecordsPreservingOrder } from './event-module-mapper.mjs';
import { createAutomaticSync } from './automatic-sync.mjs';
import { createMiOrganizerThreeWaySync } from './mi-organizer-three-way-sync.mjs';
import { mountThreeWayPilot } from './three-way-pilot.mjs';

const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});
const style = document.createElement('style');
style.textContent = `
#agendaCloudSync{margin:12px 0;padding:14px;background:#fff;border:1px solid #dbe5ee;border-radius:16px;box-shadow:0 4px 14px #17203310}
#agendaCloudSync h3{margin:0 0 7px;color:#17345f;font-size:17px}
#agendaCloudSync p{margin:5px 0;color:#66758a;font-size:13px;line-height:1.45}
#agendaCloudSync button{border:0;border-radius:10px;padding:10px 13px;font-weight:700;background:#174f91;color:white}
#agendaCloudSync button:disabled{opacity:.55}
#agendaCloudSync .sync-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:9px}
#agendaCloudSync #agendaSyncApply{background:#365d48}
#agendaCloudSync #agendaSyncAttachments{background:#67518b}
#agendaCloudSync .sync-status{margin-top:9px;padding:10px;border-radius:9px;background:#f3f6fb;font-size:13px;white-space:pre-wrap}
#agendaCloudSync .sync-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:10px}
#agendaCloudSync .sync-stat{padding:9px;border:1px solid #e1e8f0;border-radius:9px;font-size:12px;color:#66758a}
#agendaCloudSync .sync-stat strong{display:block;color:#17345f;font-size:20px}
`;
document.head.append(style);
const root = document.createElement('section');
root.id = 'agendaCloudSync';
root.innerHTML = '<h3>🔄 Sincronización</h3><p>La sincronización automática revisa cambios al abrir la aplicación, al recuperar conexión y periódicamente. Los botones manuales siguen disponibles como respaldo. Solo agrega registros faltantes; los conflictos detienen la transferencia.</p><button id="agendaSyncPreview" type="button">Revisar diferencias</button><div class="sync-actions"><button id="agendaSyncPublish" type="button" disabled>Subir registros nuevos</button><button id="agendaSyncApply" type="button" disabled>Descargar registros nuevos</button><button id="agendaSyncAttachments" type="button" disabled>Sincronizar adjuntos</button></div><div id="agendaSyncStatus" class="sync-status" role="status">Comprobando sesión…</div><div id="agendaSyncResults"></div>';
const host = document.querySelector('#configPanel');
if (!host) throw new Error('No se encontró el panel de Configuración para mostrar la sincronización.');
const configHeader = host.querySelector(':scope > .top');
if (configHeader?.nextSibling) host.insertBefore(root, configHeader.nextSibling);
else host.append(root);
const status = root.querySelector('#agendaSyncStatus');
const results = root.querySelector('#agendaSyncResults');
const button = root.querySelector('#agendaSyncPreview');
const publishButton = root.querySelector('#agendaSyncPublish');
const applyButton = root.querySelector('#agendaSyncApply');
const attachmentsButton = root.querySelector('#agendaSyncAttachments');
let latestReport = null;
let attachmentSync = null;
let automaticSync = null;
let manualPreviewRunning = false;
const ORGANIZER_EDIT_KEY = 'miAgendaOrganizerLastEditAt_v1';
function markOrganizerEdited() {
  try { localStorage.setItem(ORGANIZER_EDIT_KEY, String(Date.now())); } catch {}
}
function organizerReadyForSync() {
  let lastEdit = 0;
  try { lastEdit = Number(localStorage.getItem(ORGANIZER_EDIT_KEY) || 0); } catch {}
  if (lastEdit && Date.now() - lastEdit < 20000) return false;
  const rows = window.agendaSyncBridge?.readOrganizerRows?.();
  return Array.isArray(rows);
}
document.addEventListener('input', (event) => {
  if (event.target?.closest?.('#miOrganizerPanel')) markOrganizerEdited();
}, true);
document.addEventListener('change', (event) => {
  if (event.target?.closest?.('#miOrganizerPanel')) markOrganizerEdited();
}, true);
document.addEventListener('click', (event) => {
  if (event.target?.closest?.('#miOrganizerAdd, #miOrganizerPanel [data-delete], #miOrganizerPanel [data-remove-file]')) markOrganizerEdited();
}, true);

function show(message) { status.textContent = message; }
function localModules() {
  const events = window.agendaSyncBridge?.readEvents();
  const organizerRows = window.agendaSyncBridge?.readOrganizerRows();
  if (!Array.isArray(events) || !Array.isArray(organizerRows)) {
    throw new Error('No se pudo acceder de forma segura a los registros locales.');
  }
  return { ...partitionAgendaEvents(events), mi_organizer: organizerRows };
}
async function initialize() {
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (!data.session?.user) {
    show('No hay una sesión iniciada. Inicia sesión desde la pantalla de acceso para consultar la nube. Tus datos locales siguen disponibles.');
    button.disabled = true;
    return;
  }
  const { data: memberships, error: memberError } = await client.from('organization_members')
    .select('organization_id, status, organizations(id, name)')
    .eq('user_id', data.session.user.id)
    .eq('status', 'active');
  if (memberError) throw memberError;
  const active = (memberships || []).filter((item) => item.organizations);
  if (active.length !== 1) {
    show(active.length ? 'Esta cuenta tiene más de una organización activa. La selección debe definirse antes de consultar datos.' :
      'La cuenta no tiene una organización activa. Solicita al administrador que revise la membresía.');
    button.disabled = true;
    return;
  }
  const organization = active[0].organizations;
  const adapter = createAgendaSyncAdapter({ client, organizationId: active[0].organization_id });
  const attachmentStorage = createAttachmentStorage({ client, organizationId: active[0].organization_id });
  await mountThreeWayPilot({
    adapter, attachmentStorage, organizationId: active[0].organization_id,
    bridge: window.agendaSyncBridge
  });
  if (new URLSearchParams(window.location.search).get('threeWayPilot') === '1' &&
      new URLSearchParams(window.location.search).get('miOrganizerSync') !== 'test') {
    show('Modo de prueba de tres vías activo. La sincronización habitual y sus botones están pausados en esta pantalla.');
    button.disabled = true;
    publishButton.disabled = true;
    applyButton.disabled = true;
    attachmentsButton.disabled = true;
    return;
  }
  // Explicit opt-in, strictly scoped to one uniquely named test record.
  // The three-way coordinator cannot see or mutate any other Mi Organizador row.
  const organizerThreeWayOptIn =
    new URLSearchParams(window.location.search).get('miOrganizerSync') === 'test';
  if (organizerThreeWayOptIn) {
    const testLabel = 'PRUEBA SINCRONIZACIÓN EDITAR-ELIMINAR';
    const testIdStorageKey = 'miAgendaThreeWayTestRecordId_v1';
    const organizerRows = window.agendaSyncBridge?.readOrganizerRows?.() || [];
    const matches = organizerRows.filter((row) =>
      String(row.task || row.title || row.name || '').trim().toUpperCase() === testLabel
    );
    let recordId = '';
    try { recordId = localStorage.getItem(testIdStorageKey) || ''; } catch {}
    if (matches.length === 1) {
      recordId = String(matches[0].id);
      try { localStorage.setItem(testIdStorageKey, recordId); } catch {}
    }
    const experimental = document.createElement('section');
    experimental.id = 'miOrganizerThreeWayTest';
    experimental.style.cssText = 'margin:12px 0;padding:14px;border:1px dashed #9aaec4;border-radius:12px;background:#f8fafc';
    experimental.innerHTML = '<h3 style="margin:0 0 7px">Prueba controlada · un solo pendiente</h3><p style="margin:0 0 10px;font-size:13px;color:#526174">Esta prueba solo puede leer o modificar el pendiente llamado exactamente “' + testLabel + '”. Los demás registros quedan fuera.</p><button id="moThreeWayPreview" type="button">Revisar cambios</button> <button id="moThreeWayBaseline" type="button" hidden>Tomar referencia original de la nube</button> <button id="moThreeWayApply" type="button" disabled>Aplicar sincronización</button><div id="moThreeWayStatus" role="status" style="margin-top:9px;font-size:13px;white-space:pre-wrap"></div>';
    root.append(experimental);
    const previewButton = experimental.querySelector('#moThreeWayPreview');
    const applyButton = experimental.querySelector('#moThreeWayApply');
    const baselineButton = experimental.querySelector('#moThreeWayBaseline');
    const panelStatus = experimental.querySelector('#moThreeWayStatus');
    const conflictDetails = document.createElement('div');
    conflictDetails.id = 'moThreeWayConflictDetails';
    conflictDetails.style.cssText = 'margin-top:10px;font-size:13px;line-height:1.45;overflow-wrap:anywhere';
    experimental.append(conflictDetails);
    const displayValue = (value) => {
      if (value === undefined) return '(sin campo)';
      if (value === null) return 'null';
      if (typeof value === 'string') return value === '' ? '(vacío)' : value;
      try { return JSON.stringify(value, null, 2); } catch { return String(value); }
    };
    const renderConflictDetails = (conflicts) => {
      conflictDetails.replaceChildren();
      if (!conflicts.length) return;
      const heading = document.createElement('h4');
      heading.textContent = 'Detalle de conflictos · solo este pendiente';
      heading.style.cssText = 'margin:8px 0;color:#8a3b32';
      conflictDetails.append(heading);
      const reasonLabels = {
        both_sides_changed: 'Android y nube cambiaron el pendiente desde la última sincronización.',
        local_delete_cloud_edit: 'El pendiente se eliminó en Android, pero fue editado en la nube.',
        local_edit_cloud_delete: 'El pendiente se editó en Android, pero fue eliminado en la nube.',
        same_id_different_new_records: 'El mismo identificador tiene contenido distinto en ambos lados.',
        local_new_record_cloud_deleted: 'El pendiente existe localmente, pero la nube registra su eliminación.'
      };
      for (const conflict of conflicts) {
        const card = document.createElement('div');
        card.style.cssText = 'margin:8px 0;padding:10px;border:1px solid #e2b8b2;border-radius:9px;background:#fff';
        const title = document.createElement('strong');
        title.textContent = 'Motivo: ' + (reasonLabels[conflict.reason] || conflict.reason || 'No especificado');
        card.append(title);
        const localData = conflict.local && typeof conflict.local === 'object' ? conflict.local : null;
        const cloudData = conflict.cloud && typeof conflict.cloud === 'object' ? conflict.cloud : null;
        const keys = [...new Set([
          ...Object.keys(localData || {}),
          ...Object.keys(cloudData || {})
        ])].filter((key) => key !== 'id').sort();
        const differing = keys.filter((key) =>
          displayValue(localData?.[key]) !== displayValue(cloudData?.[key])
        );
        if (conflict.local === null || conflict.cloud === null) {
          const existence = document.createElement('p');
          existence.textContent = 'Android: ' + (conflict.local === null ? 'pendiente ausente/eliminado' : 'pendiente presente') +
            ' · Nube: ' + (conflict.cloud === null ? 'pendiente ausente/eliminado' : 'pendiente presente');
          card.append(existence);
        }
        if (differing.length) {
          for (const field of differing) {
            const block = document.createElement('div');
            block.style.cssText = 'margin-top:8px;padding-top:7px;border-top:1px solid #eee';
            const label = document.createElement('strong');
            label.textContent = 'Campo: ' + field;
            const localLine = document.createElement('pre');
            localLine.style.cssText = 'white-space:pre-wrap;margin:4px 0';
            localLine.textContent = 'Android: ' + displayValue(localData?.[field]);
            const cloudLine = document.createElement('pre');
            cloudLine.style.cssText = 'white-space:pre-wrap;margin:4px 0';
            cloudLine.textContent = 'Nube: ' + displayValue(cloudData?.[field]);
            block.append(label, localLine, cloudLine);
            card.append(block);
          }
        } else if (conflict.local !== null && conflict.cloud !== null) {
          const note = document.createElement('p');
          note.textContent = 'No se detectaron campos distintos en la comparación visible. Revisa el motivo y los datos completos.';
          card.append(note);
        }
        conflictDetails.append(card);
      }
    };
    if (matches.length > 1) {
      previewButton.disabled = true;
      panelStatus.textContent = 'Prueba detenida: hay más de un pendiente con el nombre exacto. No se modificó nada.';
    } else if (!recordId) {
      previewButton.disabled = true;
      panelStatus.textContent = 'Primero crea en Mi Organizador un pendiente nuevo con este nombre exacto: ' + testLabel + '. Después vuelve a abrir esta pantalla.';
    } else {
      let threeWay = null;
      let latestThreeWay = null;
      try {
        await adapter.pullTombstones('mi_organizer', { limit: 1 });
        threeWay = createMiOrganizerThreeWaySync({
          adapter,
          organizationId: active[0].organization_id,
          bridge: window.agendaSyncBridge,
          recordId,
          tombstonesEnabled: true
        });
        panelStatus.textContent = 'Registro de prueba identificado. Solo ese ID está dentro del alcance. Pulsa “Revisar cambios” para preparar la comparación; todavía no se modificó nada.';
        previewButton.addEventListener('click', async () => {
          previewButton.disabled = true;
          applyButton.disabled = true;
          panelStatus.textContent = 'Revisando únicamente el pendiente de prueba…';
          try {
            latestThreeWay = await threeWay.preview();
            const item = latestThreeWay.modules[0];
            const counts = item.plan.counts;
            baselineButton.hidden = item.baselineRevision !== 0;
            applyButton.disabled = true;
            renderConflictDetails(item.plan.actions.conflicts || []);
            panelStatus.textContent =
              'Pendiente de prueba: ' + recordId + '\\n' +
              counts.createCloud + ' subir · ' + counts.createLocal + ' descargar · ' +
              counts.updateCloud + ' actualizar nube · ' + counts.updateLocal + ' actualizar dispositivo · ' +
              counts.deleteCloud + ' eliminar en nube · ' + counts.deleteLocal + ' eliminar en dispositivo · ' +
              counts.conflicts + ' conflicto(s)' +
              (latestThreeWay.safeToApply ? '\\nSin conflictos. Revisa el resumen antes de aplicar.' :
                '\\nHay un conflicto. No se aplicará ningún cambio automáticamente.');
            const actionable = Object.entries(latestThreeWay.counts)
              .filter(([key]) => !['unchanged', 'conflicts'].includes(key))
              .reduce((sum, [, value]) => sum + value, 0);
            applyButton.disabled = item.baselineRevision === 0 || !latestThreeWay.safeToApply || actionable === 0;
          } catch (error) {
            latestThreeWay = null;
            panelStatus.textContent = 'Vista previa detenida: ' + String(error?.message || error);
          } finally { previewButton.disabled = false; }
        });
        baselineButton.addEventListener('click', async () => {
          if (threeWay.busy || baselineButton.hidden) return;
          baselineButton.disabled = true;
          applyButton.disabled = true;
          previewButton.disabled = true;
          panelStatus.textContent = 'Verificando que Android y la nube tengan exactamente el mismo pendiente. No se modificarán registros.';
          try {
            const result = await threeWay.initializeBaselineFromCloud();
            panelStatus.textContent = 'Referencia inicial establecida y verificada. ' +
              result.modules.map((item) => item.records + ' registro · referencia ' + item.baselineRevision).join(' · ') +
              '. Ahora puedes volver a revisar cambios.';
            baselineButton.hidden = true;
            latestThreeWay = null;
          } catch (error) {
            panelStatus.textContent = 'No se estableció la referencia inicial: ' + String(error?.message || error) +
              '. No se modificó ningún pendiente.';
          } finally {
            baselineButton.disabled = false;
            previewButton.disabled = false;
          }
        });
        applyButton.addEventListener('click', async () => {
          if (!latestThreeWay?.safeToApply || threeWay.busy) return;
          const counts = latestThreeWay.counts;
          const changes = Object.entries(counts).filter(([key, value]) =>
            value && !['unchanged', 'conflicts'].includes(key));
          if (!changes.length) return;
          const detail = changes.map(([key, value]) => key + ': ' + value).join('\\n');
          if (!window.confirm('Solo se aplicarán los cambios del pendiente de prueba ' + recordId +
            '. Se verificará un respaldo antes de modificar datos locales.\\n\\n' + detail +
            '\\n\\n¿Continuar?')) return;
          previewButton.disabled = true;
          applyButton.disabled = true;
          panelStatus.textContent = 'Aplicando cambios únicamente al pendiente de prueba…';
          try {
            const result = await threeWay.reconcile();
            panelStatus.textContent = 'Prueba sincronizada y verificada. ' +
              result.modules.map((item) => item.records + ' registro de prueba; baseline ' + item.baselineRevision).join(' · ') +
              '. Vuelve a revisar para confirmar que no quedan diferencias.';
            latestThreeWay = null;
          } catch (error) {
            panelStatus.textContent = 'Sincronización detenida: ' + String(error?.message || error);
            latestThreeWay = null;
          } finally {
            previewButton.disabled = false;
            applyButton.disabled = true;
          }
        });
      } catch (error) {
        previewButton.disabled = true;
        applyButton.disabled = true;
        panelStatus.textContent = 'Prueba deshabilitada: no se pudo verificar soporte de eliminaciones/permisos. ' + String(error?.message || error);
      }
    }
  }
  attachmentSync = createAttachmentSync({ storage: attachmentStorage, bridge: window.agendaSyncBridge });
  const cleanup = await window.agendaSyncBridge.clearConfirmedOrganizerTests([
    'mo_1797147459103_2crkcf',
    'mo_1797148880194_srn8nu',
    'mo_1797189109598_fr0dpc',
    'mo_1797189110816_pw7ej2'
  ]);
  if (cleanup.removedRows > 0) {
    show('Respaldo local verificado: ' + cleanup.backup +
      '\\nLimpieza de Mi Organizador: ' + cleanup.removedRows +
      ' registros y adjuntos locales retirados. La sincronización se activará ahora.');
  }
  window.__agendaCloudSync = createSafeModuleSync({
    adapter,
    moduleKeys: ['agenda', 'next_visit', 'mi_organizer'],
    async readLocal(moduleKey) { return localModules()[moduleKey]; },
    async writeLocal(moduleKey, records) {
      await window.agendaSyncBridge.backupEvents();
      if (moduleKey === 'mi_organizer') {
        const currentRows = window.agendaSyncBridge?.readOrganizerRows();
        if (!Array.isArray(currentRows)) throw new Error('No se pudieron leer los pendientes locales.');
        const byId = new Map(currentRows.map((row) => [String(row.id), row]));
        const incoming = new Map();
        for (const row of records) {
          if (!row || typeof row !== 'object' || !row.id) throw new Error('Hay un pendiente remoto sin identificador.');
          const id = String(row.id);
          if (incoming.has(id)) throw new Error('Hay identificadores duplicados en Mi Organizador: ' + id);
          incoming.set(id, row);
          const existing = byId.get(id);
          if (existing) {
            const merged = { ...existing };
            for (const field of new Set([...Object.keys(existing), ...Object.keys(row)])) {
              const localValue = existing[field], cloudValue = row[field];
              const localBlank = localValue === null || localValue === undefined ||
                (typeof localValue === 'string' && !localValue.trim());
              const cloudBlank = cloudValue === null || cloudValue === undefined ||
                (typeof cloudValue === 'string' && !cloudValue.trim());
              if (!localBlank && !cloudBlank && JSON.stringify(localValue) !== JSON.stringify(cloudValue)) {
                throw new Error('El pendiente local y el remoto tienen valores distintos en "' + field + '": ' + id);
              }
              if (localBlank && !cloudBlank) merged[field] = cloudValue;
            }
            incoming.set(id, merged);
          }
        }
        for (const id of byId.keys()) if (!incoming.has(id)) throw new Error('La descarga intentaría quitar un pendiente local: ' + id);
        const nextRows = currentRows.map((row) => incoming.get(String(row.id)) || row);
        for (const row of records) if (!byId.has(String(row.id))) nextRows.push(row);
        window.agendaSyncBridge.replaceOrganizerRows(nextRows);
        return;
      }
      const currentEvents = window.agendaSyncBridge?.readEvents();
      if (!Array.isArray(currentEvents)) throw new Error('No se pudo leer la agenda local antes de aplicar cambios.');
      const combined = appendModuleRecordsPreservingOrder(currentEvents, moduleKey, records);
      window.agendaSyncBridge.replaceEvents(combined);
    }
  });
  show('Sesión verificada · ' + organization.name + '\nActivando sincronización automática…');
  automaticSync = createAutomaticSync({
    sync: window.__agendaCloudSync,
    attachmentSync,
    canRun: organizerReadyForSync,
    intervalMs: 30000,
    onStatus(message) {
      // El ciclo de fondo no debe reemplazar el resultado de una acción manual en pantalla.
      if (!manualPreviewRunning) show(message);
    }
  });
  automaticSync.start();
  window.addEventListener('pagehide', () => automaticSync?.stop(), { once: true });
}
button.addEventListener('click', async () => {
  manualPreviewRunning = true;
  button.disabled = true;
  results.replaceChildren();
  show('Consultando diferencias…');
  try {
    const report = await window.__agendaCloudSync.preview();
    latestReport = report;
    publishButton.disabled = !report.safeToPublish || report.totals.localOnly === 0;
    applyButton.disabled = report.totals.conflicts > 0 || (report.totals.cloudOnly === 0 && report.totals.cloudUpdates === 0);
    let attachmentIssue = '';
    let attachmentReady = false;
    const attachmentProbe = report.modules.find((module) => module.identical.length > 0 || (module.cloudUpdates || []).length > 0 || module.cloudOnly.length > 0);
    if (!report.totals.conflicts && attachmentSync && attachmentProbe) {
      try {
        const probeId = attachmentProbe.identical[0] || attachmentProbe.cloudUpdates?.[0]?.id || attachmentProbe.cloudOnly[0]?.id;
        await attachmentSync.checkRecord(attachmentProbe.moduleKey, probeId);
        attachmentReady = true;
      } catch (error) {
        attachmentIssue = String(error?.message || error);
      }
    }
    attachmentsButton.disabled = !attachmentReady;
    const stats = document.createElement('div');
    stats.className = 'sync-grid';
    const labels = [
      ['Solo en este dispositivo', report.totals.localOnly],
      ['Solo en la nube', report.totals.cloudOnly],
      ['Con diferencias', report.totals.conflicts],
      ['Idénticos', report.totals.identical]
    ];
    for (const [label, value] of labels) {
      const item = document.createElement('div');
      item.className = 'sync-stat';
      const strong = document.createElement('strong');
      strong.textContent = String(value);
      item.append(strong, document.createTextNode(label));
      stats.append(item);
    }
    results.append(stats);
    for (const module of report.modules) {
      const detail = document.createElement('p');
      detail.textContent = module.moduleKey + ': ' +
        module.localOnly.length + ' locales · ' + module.cloudOnly.length +
        ' en nube · ' + (module.cloudUpdates || []).length + ' por completar desde nube · ' + module.conflicts.length + ' conflictos';
      results.append(detail);
      for (const conflict of module.conflicts) {
        const line = document.createElement('p');
        line.textContent = 'Conflicto en ' + module.moduleKey + ' · ID ' + conflict.id +
          ' (requiere revisión manual).';
        results.append(line);
      }
    }
    show(report.safeToPublish
      ? 'Vista previa terminada. No se escribió ni descargó nada.' +
        (attachmentReady ? ' La consulta de adjuntos privados está disponible.' :
          attachmentIssue ? ' Adjuntos deshabilitados: ' + attachmentIssue :
          ' El botón de adjuntos se habilitará cuando haya registros idénticos en ambos lados.')
      : 'Vista previa terminada. Hay conflictos; no debe iniciarse ninguna transferencia.');
  } catch (error) {
    show('No se pudo completar la vista previa: ' + String(error?.message || error));
  } finally {
    button.disabled = false;
  }
});
initialize().catch((error) => show('No se pudo preparar la conexión: ' + String(error?.message || error)));

publishButton.addEventListener('click', async () => {
  if (!organizerReadyForSync()) { show('Termina de completar los pendientes de Mi Organizador y espera 20 segundos antes de sincronizar.'); return; }
  if (!latestReport || !latestReport.safeToPublish || !latestReport.totals.localOnly) return;
  const count = latestReport.totals.localOnly;
  if (!window.confirm('Se subirán ' + count + ' registros nuevos de Agenda y Próxima visita. No se actualizarán ni eliminarán registros existentes. ¿Continuar?')) return;
  publishButton.disabled = true;
  applyButton.disabled = true;
  attachmentsButton.disabled = true;
  button.disabled = true;
  show('Subiendo registros nuevos. Mantén abierta esta pantalla…');
  try {
    const result = await window.__agendaCloudSync.publishLocalOnly();
    let attachmentCount = 0;
    if (attachmentSync) {
      for (const record of result.published) {
        const uploaded = await attachmentSync.publishRecord(record.moduleKey, record.id);
        const downloaded = await attachmentSync.applyRecord(record.moduleKey, record.id);
        attachmentCount += uploaded.uploaded + downloaded.downloaded;
      }
    }
    show('Publicación terminada: ' + result.count + ' registros enviados; ' + attachmentCount + ' adjuntos transferidos. Actualizando vista previa…');
  } catch (error) {
    show('La publicación se detuvo: ' + String(error?.message || error) + '. Si hubo una interrupción, revisa de nuevo las diferencias antes de reintentar.');
  } finally {
    button.disabled = false;
    await button.click();
  }
});
applyButton.addEventListener('click', async () => {
  if (!organizerReadyForSync()) { show('Termina de completar los pendientes de Mi Organizador y espera 20 segundos antes de sincronizar.'); return; }
  if (!latestReport || latestReport.totals.conflicts || (!latestReport.totals.cloudOnly && !latestReport.totals.cloudUpdates)) return;
  const count = latestReport.totals.cloudOnly + latestReport.totals.cloudUpdates;
  if (!window.confirm('Se agregarán ' + latestReport.totals.cloudOnly + ' registros nuevos y se completarán ' + latestReport.totals.cloudUpdates + ' registros locales que tienen campos vacíos. Los campos locales que ya tienen contenido se conservarán. Antes se creará una copia de seguridad. ¿Continuar?')) return;
  publishButton.disabled = true;
  applyButton.disabled = true;
  attachmentsButton.disabled = true;
  button.disabled = true;
  show('Preparando copia de seguridad y agregando registros nuevos…');
  try {
    const result = await window.__agendaCloudSync.applyCloudOnly();
    let attachmentCount = 0;
    if (attachmentSync) {
      for (const record of result.applied) {
        const uploaded = await attachmentSync.publishRecord(record.moduleKey, record.id);
        const downloaded = await attachmentSync.applyRecord(record.moduleKey, record.id);
        attachmentCount += uploaded.uploaded + downloaded.downloaded;
      }
    }
    show('Sincronización de datos terminada: ' + result.count + ' registros agregados o completados; ' + attachmentCount + ' adjuntos transferidos. Actualizando vista previa…');
  } catch (error) {
    show('La descarga se detuvo: ' + String(error?.message || error) + '. Revisa la copia de seguridad y vuelve a consultar las diferencias.');
  } finally {
    button.disabled = false;
    await button.click();
  }
});


attachmentsButton.addEventListener('click', async () => {
  if (!latestReport || !attachmentSync || latestReport.totals.conflicts) return;
  const records = latestReport.modules.flatMap((module) =>
    [...module.identical, ...(module.cloudUpdates || []).map((item) => item.id), ...module.cloudOnly.map((item) => item.id)].map((id) => ({ moduleKey: module.moduleKey, id })));
  if (!records.length) return;
  if (!window.confirm('Se revisarán los adjuntos de ' + records.length +
      ' registros que ya existen en ambos lados. Se agregarán archivos faltantes sin borrar archivos locales. ¿Continuar?')) return;
  publishButton.disabled = true;
  applyButton.disabled = true;
  attachmentsButton.disabled = true;
  button.disabled = true;
  show('Sincronizando adjuntos privados. Los archivos locales se conservarán…');
  let uploaded = 0, downloaded = 0;
  try {
    for (const record of records) {
      const sent = await attachmentSync.publishRecord(record.moduleKey, record.id);
      const received = await attachmentSync.applyRecord(record.moduleKey, record.id);
      uploaded += sent.uploaded;
      downloaded += received.downloaded;
    }
    show('Adjuntos revisados: ' + uploaded + ' subidos y ' + downloaded +
      ' descargados. No se eliminó ningún archivo local. Actualizando vista previa…');
  } catch (error) {
    show('La sincronización de adjuntos se detuvo: ' +
      String(error?.message || error) +
      '. Los archivos locales se conservaron; revisa que la migración y el bucket privado estén habilitados antes de reintentar.');
  } finally {
    button.disabled = false;
    await button.click();
  }
});
