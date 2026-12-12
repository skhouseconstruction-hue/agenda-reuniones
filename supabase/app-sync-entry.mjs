import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './public-config.mjs';
import { createAgendaSyncAdapter } from './adapter.js';
import { createSafeModuleSync } from './module-sync.mjs';
import { createAttachmentStorage } from './attachments.mjs';
import { createAttachmentSync } from './attachment-sync.mjs';
import { partitionAgendaEvents, appendModuleRecordsPreservingOrder } from './event-module-mapper.mjs';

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
#agendaCloudSync #agendaSyncFiles{background:#6a527f}
#agendaCloudSync .sync-status{margin-top:9px;padding:10px;border-radius:9px;background:#f3f6fb;font-size:13px;white-space:pre-wrap}
#agendaCloudSync .sync-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:10px}
#agendaCloudSync .sync-stat{padding:9px;border:1px solid #e1e8f0;border-radius:9px;font-size:12px;color:#66758a}
#agendaCloudSync .sync-stat strong{display:block;color:#17345f;font-size:20px}
`;
document.head.append(style);
const root = document.createElement('section');
root.id = 'agendaCloudSync';
root.innerHTML = '<h3>☁️ Sincronización de Agenda</h3><p>Primero revisa las diferencias. Las transferencias son manuales y solo agregan registros que no existen en el otro lado. Los conflictos bloquean ambas acciones.</p><button id="agendaSyncPreview" type="button">Revisar diferencias</button><div class="sync-actions"><button id="agendaSyncPublish" type="button" disabled>Subir registros nuevos</button><button id="agendaSyncApply" type="button" disabled>Descargar registros nuevos</button><button id="agendaSyncFiles" type="button" disabled>Sincronizar adjuntos</button></div><div id="agendaSyncStatus" class="sync-status" role="status">Comprobando sesión…</div><div id="agendaSyncResults"></div>';
const host = document.querySelector('.app') || document.querySelector('#appRedesignMain') || document.body;
host.prepend(root);
const status = root.querySelector('#agendaSyncStatus');
const results = root.querySelector('#agendaSyncResults');
const button = root.querySelector('#agendaSyncPreview');
const publishButton = root.querySelector('#agendaSyncPublish');
const applyButton = root.querySelector('#agendaSyncApply');
const filesButton = root.querySelector('#agendaSyncFiles');
let attachmentStorageReady = false;
let latestReport = null;

function show(message) { status.textContent = message; }
function localModules() {
  const events = window.agendaSyncBridge?.readEvents();
  if (!Array.isArray(events)) throw new Error('No se pudo acceder de forma segura a los registros locales.');
  return partitionAgendaEvents(events);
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
  window.__agendaCloudAdapter = adapter;
  const attachmentStorage = createAttachmentStorage({ client, organizationId: active[0].organization_id });
  window.__agendaAttachmentSync = createAttachmentSync({ storage: attachmentStorage, bridge: window.agendaSyncBridge });
  const { error: attachmentTableError } = await client.from('record_attachments').select('id').limit(1);
  attachmentStorageReady = !attachmentTableError;
  filesButton.disabled = !attachmentStorageReady;
  if (!attachmentStorageReady) filesButton.textContent = 'Adjuntos (migración pendiente)';
  window.__agendaCloudSync = createSafeModuleSync({
    adapter,
    moduleKeys: ['agenda', 'next_visit'],
    async readLocal(moduleKey) { return localModules()[moduleKey]; },
    async writeLocal(moduleKey, records) {
      const currentEvents = window.agendaSyncBridge?.readEvents();
      if (!Array.isArray(currentEvents)) {
        throw new Error('No se pudo leer la agenda local antes de aplicar cambios.');
      }
      window.agendaSyncBridge.backupEvents();
      const combined = appendModuleRecordsPreservingOrder(currentEvents, moduleKey, records);
      window.agendaSyncBridge.replaceEvents(combined);
    }
  });
  show('Sesión verificada · ' + organization.name + '\nLa vista previa está lista. No se ha modificado ningún dato.');
}
button.addEventListener('click', async () => {
  button.disabled = true;
  results.replaceChildren();
  show('Consultando diferencias…');
  try {
    const report = await window.__agendaCloudSync.preview();
    latestReport = report;
    publishButton.disabled = !report.safeToPublish || report.totals.localOnly === 0;
    applyButton.disabled = report.totals.conflicts > 0 || report.totals.cloudOnly === 0;
    filesButton.disabled = !attachmentStorageReady || report.totals.conflicts > 0;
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
        ' en nube · ' + module.conflicts.length + ' conflictos';
      results.append(detail);
      for (const conflict of module.conflicts) {
        const line = document.createElement('p');
        line.textContent = 'Conflicto en ' + module.moduleKey + ' · ID ' + conflict.id +
          ' (requiere revisión manual).';
        results.append(line);
      }
    }
    show(report.safeToPublish
      ? 'Vista previa terminada. No se escribió ni descargó nada.'
      : 'Vista previa terminada. Hay conflictos; no debe iniciarse ninguna transferencia.');
  } catch (error) {
    show('No se pudo completar la vista previa: ' + String(error?.message || error));
  } finally {
    button.disabled = false;
  }
});
initialize().catch((error) => show('No se pudo preparar la conexión: ' + String(error?.message || error)));

publishButton.addEventListener('click', async () => {
  if (!latestReport || !latestReport.safeToPublish || !latestReport.totals.localOnly) return;
  const count = latestReport.totals.localOnly;
  if (!window.confirm('Se subirán ' + count + ' registros nuevos de Agenda y Próxima visita. No se actualizarán ni eliminarán registros existentes. ¿Continuar?')) return;
  publishButton.disabled = true;
  applyButton.disabled = true;
  button.disabled = true;
  show('Subiendo registros nuevos. Mantén abierta esta pantalla…');
  try {
    const result = await window.__agendaCloudSync.publishLocalOnly();
    if (attachmentStorageReady) {
      const files = await syncAllAttachments();
      show('Publicación terminada: ' + result.count + ' registros · ' + files.uploaded + ' archivos subidos · ' + files.downloaded + ' descargados. Actualizando vista previa…');
    } else show('Se publicaron ' + result.count + ' registros. Los adjuntos quedan pendientes hasta aplicar la migración de almacenamiento. Los archivos locales se conservaron.');
  } catch (error) {
    show('La publicación se detuvo: ' + String(error?.message || error) + '. Si hubo una interrupción, revisa de nuevo las diferencias antes de reintentar.');
  } finally {
    button.disabled = false;
    await button.click();
  }
});
applyButton.addEventListener('click', async () => {
  if (!latestReport || latestReport.totals.conflicts || !latestReport.totals.cloudOnly) return;
  const count = latestReport.totals.cloudOnly;
  if (!window.confirm('Se agregarán ' + count + ' registros que solo existen en la nube. Antes de guardar se creará una copia de seguridad local. No se sobrescribirán ni eliminarán registros existentes. ¿Continuar?')) return;
  publishButton.disabled = true;
  applyButton.disabled = true;
  button.disabled = true;
  show('Preparando copia de seguridad y agregando registros nuevos…');
  try {
    const result = await window.__agendaCloudSync.applyCloudOnly();
    if (attachmentStorageReady) {
      const files = await syncAllAttachments();
      show('Descarga terminada: ' + result.count + ' registros · ' + files.downloaded + ' archivos recuperados · ' + files.uploaded + ' subidos. Actualizando vista previa…');
    } else show('Se agregaron ' + result.count + ' registros. Los adjuntos se recuperarán cuando esté aplicada la migración. Los datos locales se conservaron.');
  } catch (error) {
    show('La descarga se detuvo: ' + String(error?.message || error) + '. Revisa la copia de seguridad y vuelve a consultar las diferencias.');
  } finally {
    button.disabled = false;
    await button.click();
  }
});

async function syncAllAttachments() {
  if (!attachmentStorageReady || !window.__agendaAttachmentSync) {
    throw new Error('El almacenamiento central de adjuntos aún no está disponible. La migración de metadatos debe aplicarse primero.');
  }
  const local = localModules();
  let uploaded = 0, downloaded = 0, checked = 0;
  for (const moduleKey of ['agenda', 'next_visit']) {
    const cloud = await window.__agendaCloudAdapter.pullModule(moduleKey, { limit: 1000 });
    const cloudRows = Array.isArray(cloud) ? cloud : [];
    const cloudIds = new Set(cloudRows.map((row) => String(row.record_key)));
    for (const record of local[moduleKey]) {
      if (!cloudIds.has(String(record.id))) continue;
      const pushed = await window.__agendaAttachmentSync.publishRecord(moduleKey, String(record.id));
      const pulled = await window.__agendaAttachmentSync.applyRecord(moduleKey, String(record.id));
      uploaded += pushed.uploaded;
      downloaded += pulled.downloaded;
      checked += 1;
    }
  }
  return { uploaded, downloaded, checked };
}
filesButton.addEventListener('click', async () => {
  if (!attachmentStorageReady) return;
  filesButton.disabled = true;
  publishButton.disabled = true;
  applyButton.disabled = true;
  button.disabled = true;
  show('Comprobando y sincronizando los adjuntos de los registros compartidos…');
  try {
    const result = await syncAllAttachments();
    show('Adjuntos sincronizados: ' + result.uploaded + ' subidos · ' + result.downloaded + ' descargados · ' + result.checked + ' registros revisados. Los archivos locales se conservaron.');
  } catch (error) {
    show('La sincronización de adjuntos quedó incompleta: ' + String(error?.message || error) + '. Los archivos locales no se eliminaron; vuelve a intentarlo después de revisar permisos y conexión.');
  } finally {
    button.disabled = false;
    filesButton.disabled = !attachmentStorageReady;
    await button.click();
  }
});
