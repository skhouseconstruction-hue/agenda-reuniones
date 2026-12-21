import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './public-config.mjs';

const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});
const $ = (id) => document.getElementById(id);
const status = $('status'), people = $('people');
// Catálogo visible del menú principal y selector de agendas.
 // Las claves son identificadores estables para guardar los permisos por módulo.
const MODULES = Object.freeze([
  { key: 'agenda_personal', label: 'Agenda personal' },
  { key: 'mi_agenda', label: 'Mi Agenda' },
  { key: 'inicio', label: 'Inicio' },
  { key: 'mi_organizador', label: 'Mi organizador' },
  { key: 'next_visit', label: 'Próxima visita' },
  { key: 'conmemoracion', label: 'Conmemoración' },
  { key: 'cartas_anuncios', label: 'Cartas y Anuncios' },
  { key: 'visita_pastoreo', label: 'Visita de pastoreo' },
  { key: 'asignacion', label: 'Asignación' },
  { key: 'mi_servicio', label: 'Mi servicio' },
  { key: 'literatura', label: 'Literatura' },
  { key: 'configuracion', label: 'Configuración' },
  { key: 'ver_agenda', label: 'Ver Agenda' },
  { key: 'historial_fechas', label: 'Historial de fechas anteriores' }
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
        ${MODULES.map((module) => {
          const grant = memberModules.get(module.key) || {};
          return `<fieldset><legend>${escapeHtml(module.label)}</legend><div class="permission-grid">${ACTIONS.map((action) =>
            `<label class="check"><input type="checkbox" data-module="${module.key}" data-action="${action.key}" ${grant[action.key] ? 'checked' : ''}> ${action.label}</label>`
          ).join('')}</div></fieldset>`;
        }).join('')}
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
    for (const module of MODULES) {
      const values = {};
      for (const action of ACTIONS) {
        values[action.key] = Boolean(card.querySelector(`[data-module="${module.key}"][data-action="${action.key}"]`)?.checked);
      }
      const any = Object.values(values).some(Boolean);
      const query = client.from('member_privileges').delete()
        .eq('organization_id', organizationId).eq('user_id', userId).eq('module_key', module.key);
      if (any) {
        const { error } = await client.from('member_privileges').upsert({
          organization_id: organizationId, user_id: userId, module_key: module.key, ...values
        }, { onConflict: 'organization_id,user_id,module_key' });
        if (error) throw error;
      } else {
        const { error } = await query;
        if (error) throw error;
      }
    }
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
  show('Enviando invitación segura…');
  try {
    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw sessionError;
    const accessToken = sessionData.session?.access_token;
    if (!accessToken) throw new Error('Tu sesión expiró. Inicia sesión nuevamente.');
    const response = await fetch(SUPABASE_URL + '/functions/v1/invite-member', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + accessToken,
        'apikey': SUPABASE_PUBLISHABLE_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        organization_id: organizationId,
        display_name: $('inviteName').value.trim(),
        email: $('inviteEmail').value.trim(),
        redirect_to: 'https://skhouseconstruction-hue.github.io/agenda-reuniones/acceso.html'
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'No fue posible agregar al usuario.');
    $('inviteForm').reset();
    await load();
    show(result.message || 'Usuario agregado correctamente.', 'ok');
  } catch (error) {
    show('No se pudo agregar el usuario. ' + String(error?.message || ''), 'error');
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
