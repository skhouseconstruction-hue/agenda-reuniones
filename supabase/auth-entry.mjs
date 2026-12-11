import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { createAgendaAuth } from './auth.mjs';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './public-config.mjs';

const $ = (id) => document.getElementById(id);
const form = $('loginForm'), status = $('status'), loginButton = $('loginButton');
const panel = $('sessionPanel'), sessionInfo = $('sessionInfo');
const recoveryForm = $('recoveryForm');
const volunteersLink = $('volunteersLink');
const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});
const auth = createAgendaAuth({ client });

function show(message, kind = '') {
  status.textContent = message;
  status.className = 'status' + (kind ? ' ' + kind : '');
}
function safeError(error) {
  const message = String(error?.message || 'No fue posible completar la operación.');
  return message.length > 220 ? message.slice(0, 220) + '…' : message;
}
async function renderSession(user) {
  if (!user) {
    volunteersLink?.classList.add('hidden');
    panel.classList.add('hidden');
    form.classList.remove('hidden');
    return;
  }
  form.classList.add('hidden');
  panel.classList.remove('hidden');
  try {
    const memberships = await auth.listMyOrganizations();
    const active = memberships.filter((item) => item.status === 'active' && item.organizations);
    if (!active.length) {
      sessionInfo.textContent = 'Sesión iniciada, pero esta cuenta no tiene una organización activa. Solicita al administrador que revise tu membresía.';
      show('Acceso autenticado; membresía pendiente de revisión.', 'error');
      return;
    }
    sessionInfo.textContent = 'Identidad verificada: ' + user.email + '\nOrganización(es): ' +
      active.map((item) => item.organizations.name).join(', ');
    volunteersLink?.classList.add('hidden');
    for (const membership of active) {
      const { data: grants, error: grantError } = await client.from('member_privileges')
        .select('module_key,can_manage')
        .eq('organization_id', membership.organization_id)
        .eq('user_id', user.id).eq('module_key', '*').eq('can_manage', true);
      if (grantError) throw grantError;
      if (grants?.length) { volunteersLink?.classList.remove('hidden'); break; }
    }
    show('Inicio de sesión correcto. La conexión de los módulos aún está desactivada para proteger los datos existentes.', 'ok');
  } catch (error) {
    sessionInfo.textContent = 'No se pudo verificar la membresía de la organización.';
    show(safeError(error), 'error');
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginButton.disabled = true;
  show('Verificando credenciales…');
  try {
    const result = await auth.signIn($('email').value, $('password').value);
    $('password').value = '';
    await renderSession(result.user);
  } catch (error) {
    $('password').value = '';
    show(safeError(error), 'error');
  } finally {
    loginButton.disabled = false;
  }
});

$('forgotButton').addEventListener('click', async () => {
  const email = $('email').value.trim();
  if (!email) { show('Escribe primero tu correo electrónico.', 'error'); return; }
  try {
    await auth.requestPasswordReset(email, window.location.href.split('#')[0]);
    show('Si la cuenta existe, recibirás instrucciones para recuperar la contraseña.', 'ok');
  } catch (error) { show(safeError(error), 'error'); }
});

recoveryForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = $('newPassword').value;
  if (password.length < 10) { show('La contraseña debe tener al menos 10 caracteres.', 'error'); return; }
  if (password !== $('confirmPassword').value) { show('Las contraseñas no coinciden.', 'error'); return; }
  try {
    const { error } = await client.auth.updateUser({ password });
    if (error) throw error;
    recoveryForm.classList.add('hidden');
    recoveryForm.reset();
    show('Contraseña actualizada correctamente.', 'ok');
  } catch (error) { show(safeError(error), 'error'); }
});

$('signOutButton').addEventListener('click', async () => {
  try {
    await auth.signOut();
    await renderSession(null);
    show('Sesión cerrada en este dispositivo.', 'ok');
  } catch (error) { show(safeError(error), 'error'); }
});

const restored = await auth.restoreSession().catch((error) => {
  show(safeError(error), 'error');
  return { user: null };
});
await renderSession(restored.user);
auth.onSessionChange(({ event, user }) => {
  if (event === 'PASSWORD_RECOVERY') {
    recoveryForm.classList.remove('hidden');
    panel.classList.add('hidden');
    form.classList.add('hidden');
    show('Escribe y confirma tu nueva contraseña.', 'ok');
    return;
  }
  if (event === 'SIGNED_OUT') recoveryForm.classList.add('hidden');
  void renderSession(user);
});
