import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const root = process.cwd();
const mime = { '.html':'text/html; charset=utf-8', '.mjs':'text/javascript; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.svg':'image/svg+xml', '.css':'text/css' };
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
  // Supabase se simula dentro del navegador: nunca se usa una cuenta ni datos reales.
  // El test verifica tanto el rechazo sin sesión como la entrada con sesión y membresía.
  await context.route('https://**/*', route => {
    if (route.request().url() === 'https://esm.sh/@supabase/supabase-js@2') {
      return route.fulfill({
        status: 200,
        contentType: 'text/javascript',
        body: `export function createClient(){
          const user={id:'browser-smoke-user',email:'smoke@example.invalid'};
          const auth={
            async getSession(){return {data:{session:localStorage.getItem('agenda-test-authenticated')==='yes'?{user}:null},error:null};},
            async getUser(){return {data:{user:localStorage.getItem('agenda-test-authenticated')==='yes'?user:null},error:null};},
            onAuthStateChange(callback){return {data:{subscription:{unsubscribe(){}}}};},
            async signInWithPassword(){localStorage.setItem('agenda-test-authenticated','yes');return {data:{user},error:null};},
            async resetPasswordForEmail(){return {error:null};},
            async updateUser(){return {data:{user},error:null};},
            async signOut(){localStorage.removeItem('agenda-test-authenticated');return {error:null};}
          };
          return {auth,from(){const q={select(){return q;},eq(){return q;},then(resolve){resolve({data:[{organization_id:'test-org',status:'active',organizations:{id:'test-org',name:'Agenda de prueba'}}],error:null});}};return q;}};
        }`
      });
    }
    return route.abort();
  });
  const unauthPage = await context.newPage();
  await unauthPage.goto('http://127.0.0.1:4173/', { waitUntil: 'load' });
  await unauthPage.waitForURL('**/acceso.html');
  await unauthPage.locator('#loginForm').waitFor({ state: 'visible' });
  await unauthPage.close();
  console.log('✓ Acceso: sin sesión, la entrada principal redirige a iniciar sesión.');

  // Probar el formulario de recuperación en un dispositivo/navegador sin sesión previa.
  const recoveryPage = await context.newPage();
  await recoveryPage.addInitScript(() => localStorage.setItem('agenda-test-authenticated', 'yes'));
  await recoveryPage.goto('http://127.0.0.1:4173/acceso.html#access_token=simulated&type=recovery', { waitUntil: 'load' });
  await recoveryPage.locator('#recoveryForm').waitFor({ state: 'visible' });
  await recoveryPage.locator('#newPassword').fill('NuevaClaveSegura123');
  await recoveryPage.locator('#confirmPassword').fill('NuevaClaveSegura123');
  await recoveryPage.locator('#recoveryForm button[type="submit"]').click();
  await recoveryPage.waitForURL('**/index.html');
  await recoveryPage.locator('.app').waitFor({ state: 'visible' });
  console.log('✓ Recuperación: detecta el enlace, valida sesión, actualiza contraseña y regresa a Mi Agenda.');

  const forgotPage = await context.newPage();
  // Reuse of the same browser context preserves the previous simulated login.
  // Clear it explicitly so this scenario represents a genuinely new device.
  await forgotPage.addInitScript(() => localStorage.removeItem('agenda-test-authenticated'));
  await forgotPage.goto('http://127.0.0.1:4173/acceso.html', { waitUntil: 'load' });
  await forgotPage.locator('#loginForm').waitFor({ state: 'visible' });
  await forgotPage.locator('#email').fill('smoke@example.invalid');
  await forgotPage.locator('#forgotButton').click();
  await forgotPage.locator('#status').filter({ hasText: 'Solicitud enviada' }).waitFor({ state: 'visible' });
  console.log('✓ Recuperación: envía solicitud usando el correo indicado en el dispositivo nuevo.');
  await forgotPage.close();
  await recoveryPage.close();

  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem('agenda-test-authenticated', 'yes'));
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('http://127.0.0.1:4173/', { waitUntil: 'load' });

  // Con sesión y membresía activa simuladas, el guard permite mostrar la aplicación.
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

  // Regresión: el elemento Inicio del menú debe mostrar la pantalla principal,
  // incluso cuando la preferencia de entrada deja visible el resumen mensual.
  await page.evaluate(() => showServiceMonth());
  await page.locator('#appRedesignMenuToggle').click();
  await page.locator('#appRedesignSidebar .redesign-nav-btn').filter({ hasText: 'Inicio' }).click();
  await page.locator('#home').waitFor({ state: 'visible' });
  if (await page.locator('#serviceMonthPanel').isVisible()) {
    throw new Error('El botón Inicio dejó visible Servicio durante el mes.');
  }
  console.log('✓ Menú: Inicio muestra la pantalla principal y oculta Servicio durante el mes.');

  // Matriz de tamaños representativos: Android, iPad vertical/horizontal y Windows.
  const deviceProfiles = [
    { name: 'Android compacto', width: 360, height: 800 },
    { name: 'Android estándar', width: 393, height: 844 },
    { name: 'iPad vertical', width: 820, height: 1180 },
    { name: 'iPad horizontal', width: 1180, height: 820 },
    { name: 'Windows escritorio', width: 1366, height: 768 }
  ];
  for (const profile of deviceProfiles) {
    await page.setViewportSize({ width: profile.width, height: profile.height });
    const dimensions = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      document: document.documentElement.scrollWidth,
      app: document.querySelector('.app')?.getBoundingClientRect().width || 0
    }));
    if (dimensions.document > dimensions.viewport + 2) {
      throw new Error(profile.name + ': desbordamiento horizontal (' + dimensions.document + 'px > ' + dimensions.viewport + 'px).');
    }
    if (dimensions.app <= 0) throw new Error(profile.name + ': la aplicación no tiene ancho visible.');
    console.log('✓ Diseño adaptable ' + profile.name + ': ' + dimensions.viewport + 'px, sin desbordamiento horizontal.');
  }

  if (pageErrors.length) throw new Error('Errores JavaScript en navegador: ' + pageErrors.join(' | '));
  console.log('✓ Sin errores JavaScript no controlados en los flujos probados.');
  await context.close();
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
