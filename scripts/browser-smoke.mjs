import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const root = process.cwd();
const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8', '.json':'application/json', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.svg':'image/svg+xml', '.css':'text/css' };
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const relative = normalize(pathname).replace(/^([/\\\\])+/, '') || 'index.html';
    const file = join(root, relative);
    if (!file.startsWith(root)) throw new Error('Ruta no permitida');
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
});
await new Promise(resolve => server.listen(4173, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  // Datos y almacenamiento pertenecen exclusivamente a este contexto efímero.
  await context.route('https://**/*', route => {
    if (route.request().url().startsWith('https://esm.sh/@supabase/supabase-js@2')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `export function createClient(){return {auth:{getSession:async()=>({data:{session:null},error:null})}};}`
      });
    }
    return route.abort();
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('http://127.0.0.1:4173/', { waitUntil: 'load' });

  // La versión actual entra directamente a Mi Agenda; el selector inicial está
  // deliberadamente oculto por startup-chooser-no-flash.
  await page.locator('.app').waitFor({ state: 'visible' });
  await page.locator('#home').waitFor({ state: 'visible' });

  // El panel de sincronización debe arrancar de forma segura sin una sesión.
  await page.locator('#agendaCloudSync').waitFor({ state: 'visible' });
  await page.locator('#agendaSyncStatus').filter({ hasText: 'No hay una sesión iniciada' }).waitFor({ state: 'visible' });
  if (!(await page.locator('#agendaSyncPreview').isDisabled())) {
    throw new Error('La vista previa de nube debe permanecer deshabilitada sin sesión.');
  }
  if (!(await page.locator('#agendaSyncPublish').isDisabled()) || !(await page.locator('#agendaSyncApply').isDisabled())) {
    throw new Error('Las transferencias deben permanecer deshabilitadas sin sesión.');
  }
  console.log('✓ Panel de sincronización: carga en navegador y bloquea transferencias sin sesión.');
  if (await page.locator('#agendaChooser').isVisible()) {
    throw new Error('El selector inicial no debería mostrarse en la entrada directa actual.');
  }
  console.log('✓ Inicio actual: entrada directa a Mi Agenda y pantalla Inicio visible.');

  // Cambiar al módulo Agenda personal desde el selector integrado del menú lateral.
  const switcher = page.locator('#appAgendaSwitcher');
  await switcher.waitFor({ state: 'visible' });
  await switcher.locator('[data-agenda-mode="personal"]').click();
  await page.locator('#personalAgendaPanel').waitFor({ state: 'visible' });
  await page.locator('#personalAgendaPreviewCard button').filter({ hasText: 'Agregar' }).first().click();
  await page.locator('#personalSubject').fill('PRUEBA AUTOMATIZADA E2E');
  await page.locator('#personalName').fill('Registro ficticio');
  await page.locator('#personalDateTime').fill('2099-06-15T10:30');
  await page.locator('#personalAgendaFormCard button').filter({ hasText: 'Guardar' }).click();
  const entry = page.locator('#personalAgendaPreviews .personal-preview').filter({ hasText: 'PRUEBA AUTOMATIZADA E2E' });
  await entry.waitFor({ state: 'visible' });
  await entry.getByRole('button', { name: /Editar/ }).click();
  await page.locator('#personalSubject').fill('PRUEBA AUTOMATIZADA E2E EDITADA');
  await page.locator('#personalAgendaFormCard button').filter({ hasText: 'Guardar' }).click();
  const edited = page.locator('#personalAgendaPreviews .personal-preview').filter({ hasText: 'PRUEBA AUTOMATIZADA E2E EDITADA' });
  await edited.waitFor({ state: 'visible' });
  page.once('dialog', dialog => dialog.accept());
  await edited.getByRole('button', { name: /Eliminar/ }).click();
  await edited.waitFor({ state: 'detached' });
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('miAgendaPersonalEntries_v1') || '[]'));
  if (stored.some(item => String(item.subject || '').includes('PRUEBA AUTOMATIZADA E2E'))) {
    throw new Error('El registro ficticio permaneció en el almacenamiento temporal después de eliminarlo.');
  }
  console.log('✓ Agenda personal: crear, editar, guardar, eliminar y verificar almacenamiento temporal.');

  await page.locator('#appRedesignMenuToggle').click();
  await switcher.locator('[data-agenda-mode="main"]').click();
  await page.locator('#home').waitFor({ state: 'visible' });
  console.log('✓ Regreso a Mi Agenda desde el selector integrado.');

  // Próxima visita: validar apertura, campos principales y secciones plegables.
  await page.evaluate(() => openNextVisitEntry());
  await page.locator('#nextVisitPanel').waitFor({ state: 'visible' });
  await page.locator('#nvDate').fill('2099-06-17');
  await page.locator('#nvSpeaker').fill('Circuito de prueba');
  await page.locator('#nvWeekSpeech').fill('Tema ficticio para prueba');
  await page.locator('#nvArrangementsSection .nv-section-head').click();
  if (await page.locator('#nvArrangementsSection .nv-section-body').isVisible()) {
    throw new Error('La sección de arreglos de Próxima visita no se plegó.');
  }
  await page.locator('#nextVisitPanel').getByRole('button', { name: 'CANCELAR' }).click();
  await page.locator('#home').waitFor({ state: 'visible' });
  console.log('✓ Próxima visita: apertura, captura temporal y control de sección. No se guardó ningún evento.');

  // Mi servicio: crear y eliminar un registro ficticio dentro del contexto aislado.
  await page.evaluate(() => showService());
  await page.locator('#servicePanel').waitFor({ state: 'visible' });
  await page.locator('#servicePanel button[onclick="openServiceEntry()"]').click();
  await page.locator('#serviceEntryForm').waitFor({ state: 'visible' });
  await page.locator('#serviceType').selectOption('Horas de servicio');
  await page.locator('#serviceDate').fill('2099-06-18');
  await page.locator('#serviceHours').fill('1.5');
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#serviceSaveButton').click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('mi_agenda_servicio_v1') || '[]').some(item => item.date === '2099-06-18' && Number(item.hours) === 1.5));
  const serviceId = await page.evaluate(() => JSON.parse(localStorage.getItem('mi_agenda_servicio_v1') || '[]').find(item => item.date === '2099-06-18')?.id);
  if (!serviceId) throw new Error('No se encontró el registro ficticio de Mi servicio.');
  page.once('dialog', dialog => dialog.accept());
  await page.evaluate(id => deleteServiceRecord(id), serviceId);
  await page.waitForFunction(() => !JSON.parse(localStorage.getItem('mi_agenda_servicio_v1') || '[]').some(item => item.date === '2099-06-18'));
  console.log('✓ Mi servicio: crear, guardar y eliminar registro ficticio con almacenamiento temporal.');

  if (pageErrors.length) throw new Error('Errores JavaScript en navegador: ' + pageErrors.join(' | '));
  console.log('✓ Sin errores JavaScript no controlados en los flujos probados.');
  await context.close();
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
