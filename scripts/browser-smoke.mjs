import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const root = process.cwd();
const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.svg':'image/svg+xml', '.css':'text/css' };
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
  await context.route('https://**/*', route => route.abort());
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('http://127.0.0.1:4173/', { waitUntil: 'load' });

  // La versión actual entra directamente a Mi Agenda; el selector inicial está
  // deliberadamente oculto por startup-chooser-no-flash.
  await page.locator('.app').waitFor({ state: 'visible' });
  await page.locator('#home').waitFor({ state: 'visible' });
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

  if (pageErrors.length) throw new Error('Errores JavaScript en navegador: ' + pageErrors.join(' | '));
  console.log('✓ Sin errores JavaScript no controlados en los flujos probados.');
  await context.close();
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
