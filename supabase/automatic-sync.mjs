/**
 * Background synchronization runner.
 * Keeps the existing conservative INSERT-only / append-only policy:
 * conflicts pause the cycle; no record is updated or deleted.
 */
export function createAutomaticSync({
  sync,
  attachmentSync = null,
  onStatus = () => {},
  canRun = () => true,
  intervalMs = 30000,
  target = globalThis,
  setTimer = (fn, ms) => target.setInterval(fn, ms),
  clearTimer = (id) => target.clearInterval(id)
}) {
  if (!sync || typeof sync.preview !== 'function' ||
      typeof sync.publishLocalOnly !== 'function' ||
      typeof sync.applyCloudOnly !== 'function') {
    throw new TypeError('A safe module sync coordinator is required.');
  }
  if (!Number.isInteger(intervalMs) || intervalMs < 5000) {
    throw new RangeError('intervalMs must be at least 5000 milliseconds.');
  }

  let running = false;
  let timer = null;
  let stopped = true;
  let lastResult = null;

  async function run() {
    if (stopped || running || target.navigator?.onLine === false) return lastResult;
    if (typeof canRun === 'function' && !canRun()) {
      onStatus('Sincronización en espera: termina de editar Mi Organizador y espera unos segundos.');
      return lastResult;
    }
    running = true;
    try {
      onStatus('Sincronización automática: revisando cambios…');
      let report = await sync.preview();
      if (report.totals.conflicts > 0) {
        lastResult = { paused: true, conflicts: report.totals.conflicts };
        onStatus('Sincronización automática pausada: hay ' +
          report.totals.conflicts + ' conflicto(s). No se sobrescribió ningún dato; usa la revisión manual.');
        return lastResult;
      }

      let uploaded = 0;
      let downloaded = 0;
      if (report.totals.localOnly > 0) {
        const result = await sync.publishLocalOnly();
        uploaded = result.count;
      }
      if (report.totals.cloudOnly > 0 || report.totals.cloudUpdates > 0) {
        const result = await sync.applyCloudOnly();
        downloaded = result.count;
      }

      report = await sync.preview();
      let attachmentsUploaded = 0;
      let attachmentsDownloaded = 0;
      let attachmentWarning = '';
      if (attachmentSync && report.totals.conflicts === 0) {
        for (const module of report.modules) {
          const ids = new Set([
            ...module.identical,
            ...module.localOnly.map((item) => item.id),
            ...module.cloudOnly.map((item) => item.id),
            ...(module.cloudUpdates || []).map((item) => item.id)
          ]);
          for (const id of ids) {
            try {
              const sent = await attachmentSync.publishRecord(module.moduleKey, id);
              const received = await attachmentSync.applyRecord(module.moduleKey, id);
              attachmentsUploaded += sent.uploaded;
              attachmentsDownloaded += received.downloaded;
            } catch (error) {
              attachmentWarning = String(error?.message || error);
              break;
            }
          }
          if (attachmentWarning) break;
        }
      }

      lastResult = {
        paused: false, uploaded, downloaded,
        attachmentsUploaded, attachmentsDownloaded, attachmentWarning
      };
      const changes = uploaded + downloaded;
      onStatus(changes
        ? 'Sincronización automática completa: ' + uploaded + ' subido(s) y ' +
          downloaded + ' descargado(s).' +
          (attachmentWarning ? ' Adjuntos pendientes: ' + attachmentWarning :
            ' Adjuntos: ' + attachmentsUploaded + ' subidos y ' + attachmentsDownloaded + ' descargados.')
        : attachmentWarning
          ? 'Datos sincronizados. Los adjuntos requieren atención: ' + attachmentWarning
          : 'Todo está actualizado. Sincronización automática activa.');
      return lastResult;
    } catch (error) {
      lastResult = { paused: false, error: String(error?.message || error) };
      onStatus('No se pudo completar la sincronización automática. Se reintentará al recuperar conexión: ' + lastResult.error);
      return lastResult;
    } finally {
      running = false;
    }
  }

  function wake() { void run(); }
  function start() {
    if (!stopped) return;
    stopped = false;
    target.addEventListener?.('online', wake);
    target.addEventListener?.('focus', wake);
    timer = setTimer(wake, intervalMs);
    void run();
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    if (timer !== null) clearTimer(timer);
    timer = null;
    target.removeEventListener?.('online', wake);
    target.removeEventListener?.('focus', wake);
  }

  return Object.freeze({ run, start, stop, get running() { return running; }, get lastResult() { return lastResult; } });
}
