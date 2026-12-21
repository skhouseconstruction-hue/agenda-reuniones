import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './public-config.mjs';

const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});
const $ = (id) => document.getElementById(id);
const status = $('status'), people = $('people');
const MODULES = Object.freeze([
  { key: 'agenda', label: 'Agenda compartida' },
  { key: 'next_visit', label: 'Próxima visita' }
]);
const DISPLAY_SECTIONS = Object.freeze([
  { label: 'Agenda personal', note: 'Privada por usuario; no se asigna como permiso organizacional.' },
  { label: 'Mi Agenda', note: 'Datos personales; requiere un modelo privado antes de habilitar permisos.' },
  { label: 'Inicio', note: 'Pantalla de navegación; no requiere un permiso de datos independiente.' },
  { label: 'Mi organizador', note: 'Pendiente de definir quién puede consultar y administrar sus datos.' },
  { label: 'Próxima visita', module: 'next_visit' },
  { label: 'Conmemoración', shared: 'agenda' },
  { label: 'Cartas y Anuncios', shared: 'agenda' },
  { label: 'Visita de pastoreo', note: 'Pendiente de identificar su módulo y sus reglas de acceso.' },
  { label: 'Asignación', shared: 'agenda' },
  { label: 'Mi servicio', note: 'Contiene datos identificables; no se habilita hasta definir privacidad.' },
  { label: 'Literatura', note: 'Pendiente de definir quién puede consultar y administrar sus registros.' },
  { label: 'Configuración', note: 'Función de configuración; no es un módulo de datos independiente.' },
  { label: 'Ver Agenda', shared: 'agenda' },
  { label: 'Historial de fechas anteriores', shared: 'agenda' }
]);
const ACTIONS = Object.freeze([
  { key: 'can_view', label: 'Consultar' },
  { key: 'can_create', label: 'Crear' },
  { key: 'can_update', label: 'Editar' },
  { key: 'can_delete', label: 'Eliminar' }
]);
let organizationId = null;
let busy = false;

function show(message, kind = '') {
  status.textContent = message;
  status.className = 'status' + (kind ? ' ' + kind : '');
}
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  })[c]);
}
async function requireAdministrator() {
  const { data: sessionData, error: sessionError } = await client.auth.getSession();
  if (sessionError) throw sessionError;
  const user = sessionData.session?.user;
  if (!user) throw new Error('Inicia sesión desde acceso.html para continuar.');
  const { data: memberships, error } = await client.from('organization_members')
    .select('organization_id,status')
    .eq('user_id', user.id).eq('status', 'active');
  if (error) throw error;
  if (!memberships?.length) throw new Error('La cuenta no tiene una membresía activa.');
  // The server remains authoritative. This query succeeds only if RLS permits
  // organization-wide member listing; non-admins receive no rows or an error.
  for (const membership of memberships) {
    const { data: grants, error: grantError } = await client.from('member_privileges')
      .select('module_key,can_manage')
      .eq('organization_id', membership.organization_id)
      .eq('user_id', user.id).eq('module_key', '*').eq('can_manage', true);
    if (grantError) throw grantError;
    if (grants?.length) return membership.organization_id;
  }
  throw new Error('Tu cuenta no tiene privilegios de administración de la organización.');
}
async function load() {
  if (busy) return;
  busy = true;
  $('reload').disabled = true;
  try {
    const { data: members, error: memberError } = await client.from('organization_members')
      .select('organization_id,user_id,status,created_at')
      .eq('organization_id', organizationId).order('created_at', { ascending: true });
    if (memberError) throw memberError;
    const ids = (members || []).map((m) => m.user_id);
    const [profileResult, moduleResult] = await Promise.all([
      ids.length ? client.from('profiles').select('id,display_name').in('id', ids) : Promise.resolve({data:[],error:null}),
      client.from('member_privileges').select('user_id,module_key,can_view,can_create,can_update,can_delete')
        .eq('organization_id', organizationId),
    ]);
    if (profileResult.error) throw profileResult.error;
    if (moduleResult.error) throw moduleResult.error;
    const profiles = new Map((profileResult.data || []).map((p) => [p.id, p]));
    const modules = new Map();
    for (const grant of moduleResult.data || []) {
      if (!modules.has(grant.user_id)) modules.set(grant.user_id, new Map());
      modules.get(grant.user_id).set(grant.module_key, grant);
    }
    people.innerHTML = '';
    if (!members?.length) {
      people.innerHTML = '<div class="person">No hay usuarios registrados en esta organización.</div>';
      return;
    }
    for (const member of members) {
      const profile = profiles.get(member.user_id);
      const name = profile?.display_name?.trim() || 'Usuario sin nombre configurado';
      const memberModules = modules.get(member.user_id) || new Map();
      const card = document.createElement('article');
      card.className = 'person';
      card.dataset.userId = member.user_id;
      card.innerHTML = `
        <div class="person-top"><h2>${escapeHtml(name)}</h2>
        <span class="state ${member.status === 'active' ? '' : 'suspended'}">${member.status === 'active' ? 'Activo' : escapeHtml(member.status)}</span></div>
        <div class="muted">Identificador: ${escapeHtml(member.user_id)}</div>
        <fieldset><legend>Permisos de Agenda compartida</legend>
          <div class="muted">Estos permisos se aplican conjuntamente a: Conmemoración, Cartas y Anuncios, Asignación, Ver Agenda e Historial de fechas anteriores.</div>
          <div class="permission-grid">${ACTIONS.map((action) =>
            `<label class="check"><input type="checkbox" data-module="agenda" data-action="${action.key}" ${(memberModules.get('agenda') || {})[action.key] ? 'checked' : ''}> ${action.label}</label>`
          ).join('')}</div>
        </fieldset>
        <fieldset><legend>Próxima visita</legend><div class="permission-grid">${ACTIONS.map((action) =>
          `<label class="check"><input type="checkbox" data-module="next_visit" data-action="${action.key}" ${(memberModules.get('next_visit') || {})[action.key] ? 'checked' : ''}> ${action.label}</label>`
        ).join('')}</div></fieldset>
        <fieldset><legend>Otros apartados</legend>
          ${DISPLAY_SECTIONS.filter((section) => section.module !== 'next_visit' && !section.shared).map((section) =>
            `<div class="muted" style="padding:7px 0;border-bottom:1px solid #e5e7eb"><strong>${escapeHtml(section.label)}:</strong> ${escapeHtml(section.note)}</div>`
          ).join('')}
        </fieldset>
        <div class="actions">
          <button type="button" data-save>Guardar privilegios</button>
          <button type="button" class="secondary" data-status="${member.status === 'active' ? 'suspended' : 'active'}">${member.status === 'active' ? 'Suspender acceso' : 'Reactivar acceso'}</button>
        </div>`;
      people.append(card);
    }
    show('Usuarios cargados. Los cambios se guardan en el servidor y están sujetos a RLS.', 'ok');
  } catch (error) {
    show(String(error?.message || 'No fue posible cargar los usuarios.'), 'error');
    people.replaceChildren();
  } finally {
    busy = false;
    $('reload').disabled = false;
  }
}
async function savePrivileges(card) {
  const userId = card.dataset.userId;
  const saveButton = card.querySelector('[data-save]');
  saveButton.disabled = true;
  try {
    const privileges = MODULES.map((module) => {
      const values = {};
      for (const action of ACTIONS) {
        values[action.key] = Boolean(card.querySelector(`[data-module="${module.key}"][data-action="${action.key}"]`)?.checked);
      }
      return { module_key: module.key, ...values };
    });
    const { error } = await client.rpc('save_member_module_privileges', {
      p_organization_id: organizationId,
      p_user_id: userId,
      p_privileges: privileges
    });
    if (error) throw error;
    show('Privilegios guardados correctamente.', 'ok');
    await load();
  } catch (error) {
    show('No se pudieron guardar todos los cambios. Revisa los permisos; no se omiten errores de RLS. ' +
      String(error?.message || ''), 'error');
  } finally {
    saveButton.disabled = false;
  }
}
async function changeStatus(card, nextStatus) {
  const button = card.querySelector('[data-status]');
  button.disabled = true;
  try {
    const { error } = await client.from('organization_members')
      .update({ status: nextStatus })
      .eq('organization_id', organizationId).eq('user_id', card.dataset.userId);
    if (error) throw error;
    show(nextStatus === 'active' ? 'Acceso reactivado.' : 'Acceso suspendido.', 'ok');
    await load();
  } catch (error) {
    show('No se pudo cambiar el estado. ' + String(error?.message || ''), 'error');
  } finally { button.disabled = false; }
}
people.addEventListener('click', (event) => {
  const card = event.target.closest('.person[data-user-id]');
  if (!card) return;
  if (event.target.closest('[data-save]')) void savePrivileges(card);
  const statusButton = event.target.closest('[data-status]');
  if (statusButton) void changeStatus(card, statusButton.dataset.status);
});

$('inviteForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('inviteButton');
  button.disabled = true;
  show('Creando enlace seguro para WhatsApp…');
  try {
    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw sessionError;
    const accessToken = sessionData.session?.access_token;
    if (!accessToken) throw new Error('Tu sesión expiró. Inicia sesión nuevamente.');
    const response = await fetch(SUPABASE_URL + '/functions/v1/create-whatsapp-invitation', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + accessToken,
        'apikey': SUPABASE_PUBLISHABLE_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        organization_id: organizationId,
        display_name: $('inviteName').value.trim(),
        email: $('inviteEmail').value.trim()
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'No fue posible crear la invitación.');
    const message = 'Hola ' + result.display_name + ', te invito a unirte a Agenda-Reuniones. Abre este enlace para crear tu cuenta y activar tu acceso (vence en 48 horas y solo se usa una vez): ' + result.invitation_url;
    const whatsappUrl = 'https://wa.me/?text=' + encodeURIComponent(message);
    $('inviteForm').reset();
    show('Enlace seguro creado. Se abrirá WhatsApp para compartirlo. Si no abre, copia este enlace: ' + result.invitation_url, 'ok');
    window.location.href = whatsappUrl;
  } catch (error) {
    show('No se pudo crear la invitación. ' + String(error?.message || ''), 'error');
  } finally {
    button.disabled = false;
  }
});

$('reload').addEventListener('click', () => void load());
$('signout').addEventListener('click', async () => {
  const { error } = await client.auth.signOut({ scope: 'local' });
  if (error) show(error.message, 'error');
  else location.href = './acceso.html';
});
try {
  organizationId = await requireAdministrator();
  $('inviteForm').hidden = false;
  await load();
} catch (error) {
  show(String(error?.message || 'Acceso denegado.'), 'error');
  people.replaceChildren();
}
