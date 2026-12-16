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
          return {auth,storage:{from(){return {async upload(){return {data:{},error:null};},async download(){return {data:new Blob(['test']),error:null};},async remove(){return {data:[],error:null};}};}},channel(){return {on(){return this;},subscribe(){return this;}};},from(){const q={select(){return q;},eq(){return q;},is(){return q;},not(){return q;},order(){return q;},limit(){return q;},gt(){return q;},maybeSingle(){return Promise.resolve({data:null,error:null});},insert(){return q;},single(){return Promise.resolve({data:{},error:null});},then(resolve){resolve({data:[{organization_id:'11111111-1111-4111-8111-111111111111',status:'active',organizations:{id:'11111111-1111-4111-8111-111111111111',name:'Agenda de prueba'}}],error:null});}};return q;}};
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
  await page.addInitScript(() => { localStorage.setItem('agenda-test-authenticated', 'yes'); localStorage.setItem('miAgendaOrganizerRows_v1', '[]'); });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('http://127.0.0.1:4173/', { waitUntil: 'load' });

  // Con sesión y membresía activa simuladas, el guard permite mostrar la aplicación.
  await page.locator('.app').waitFor({ state: 'visible' });
  await page.locator('#home').waitFor({ state: 'visible' });
  // La sincronización se ofrece dentro de Configuración, no como panel global.
  await page.evaluate(() => showConfiguration());
  await page.locator('#configPanel').waitFor({ state: 'visible' });
  await page.locator('#configPanel #agendaCloudSync').waitFor({ state: 'visible' });
  await page.locator('#agendaSyncAttachments').waitFor({ state: 'visible' });
  // La inicialización queda confirmada antes de lanzar la vista previa manual.
  // El ciclo automático puede reportar errores propios del mock; eso no debe bloquear
  // la comprobación independiente del botón y del resultado de la vista previa.
  // La etiqueta de estado cambia inmediatamente cuando arranca el ciclo automático.
  // Esperar el coordinador real evita depender de un texto transitorio del panel.
  await page.waitForFunction(() => Boolean(window.__agendaCloudSync), null, { timeout: 15000 });
  await page.locator('#agendaSyncPreview').waitFor({ state: 'visible' });
  // El menú lateral puede cubrir el panel en viewport móvil; activar el botón
  // directamente permite probar el handler sin confundir una superposición visual.
  await page.locator('#agendaSyncPreview').evaluate(button => button.click());
  await page.waitForFunction(() => {
    const status = document.querySelector('#agendaSyncStatus')?.textContent || '';
    return status.includes('Vista previa terminada.') ||
      status.includes('No se pudo completar la vista previa:') ||
      status.includes('No se pudo preparar la conexión:');
  }, null, { timeout: 15000 });
  const previewStatus = await page.locator('#agendaSyncStatus').textContent();
  if (!previewStatus.includes('Vista previa terminada.')) {
    throw new Error('La vista previa no terminó correctamente: ' + previewStatus);
  }
  if (await page.locator('#agendaSyncPreview').isDisabled()) throw new Error('La vista previa debe habilitarse con sesión y organización activa.');
  if (await page.locator('.app > #agendaCloudSync').count()) throw new Error('La sincronización no debe mostrarse fuera de Configuración.');
  console.log('✓ Sincronización: acceso visible dentro de Configuración y habilitado solo tras validar sesión y membresía.');
  await page.evaluate(() => goHome());
  await page.locator('#home').waitFor({ state: 'visible' });
  if (await page.locator('#agendaChooser').isVisible()) {
    throw new Error('El selector inicial no debería mostrarse en la entrada directa actual.');
  }
  console.log('✓ Inicio actual: entrada directa a Mi Agenda y pantalla Inicio visible.');

  // Mi organizador: comprobar en viewport de tablet que eliminar no active Agregar fila.
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.evaluate(() => window.openMiOrganizer());
  await page.locator('#miOrganizerPanel').waitFor({ state: 'visible' });
  await page.locator('#miOrganizerAdd').click();
  await page.locator('#moRows tr').waitFor({ state: 'visible' });
  if (await page.locator('#moRows tr').count() !== 1) throw new Error('Agregar fila debe crear exactamente una fila.');
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#moRows [data-delete]').click();
  await page.waitForFunction(() => document.querySelectorAll('#moRows tr').length === 0);
  if (await page.locator('#moRows tr').count() !== 0) throw new Error('Eliminar fila activó una inserción inesperada en Mi organizador.');
  console.log('✓ Mi organizador en viewport tablet: agregar crea una fila y eliminar la deja en cero.');
  await page.evaluate(() => goHome());
  await page.locator('#home').waitFor({ state: 'visible' });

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

  // Restaurar el viewport móvil: en el viewport de tablet el botón del menú rediseñado está oculto.
  await page.setViewportSize({ width: 390, height: 844 });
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
