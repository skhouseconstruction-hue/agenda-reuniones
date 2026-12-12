import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { createAgendaAuth } from './auth.mjs';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './public-config.mjs';

const $ = (id) => document.getElementById(id);
const form = $('loginForm'), status = $('status'), loginButton = $('loginButton');
const panel = $('sessionPanel'), sessionInfo = $('sessionInfo');
const openAppButton = $('openAppButton');
const showPassword = $('showPassword');
showPassword?.addEventListener('change', () => { $('password').type = showPassword.checked ? 'text' : 'password'; });
const recoveryForm = $('recoveryForm');
const usersLink = $('usersLink');
let verifiedUserEmail = '';
const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});
const auth = createAgendaAuth({ client });
const recoveryParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
const queryParams = new URLSearchParams(window.location.search);
const isPasswordRecoveryUrl = ['recovery', 'invite'].includes(recoveryParams.get('type') || '') ||\n  ['recovery', 'invite'].includes(queryParams.get('type') || '');

function showRecoveryForm() {
  form.classList.add('hidden');
  panel.classList.add('hidden');
  recoveryForm.classList.remove('hidden');
  show(recoveryParams.get('type') === 'invite' || queryParams.get('type') === 'invite'\n    ? 'Invitación validada. Crea una contraseña para activar tu cuenta.'\n    : 'El enlace fue validado. Escribe y confirma tu nueva contraseña.', 'ok');
}

function show(message, kind = '') {
  status.textContent = message;
  status.className = 'status' + (kind ? ' ' + kind : '');
}
function safeError(error) {
  const message = String(error?.message || 'No fue posible completar la operación.');
  return message.length > 220 ? message.slice(0, 220) + '…' : message;
}
async function renderSession(user) {
  verifiedUserEmail = user?.email || '';
  if (!user) {
    usersLink?.classList.add('hidden');
    panel.classList.add('hidden');
    form.classList.remove('hidden');
    return false;
  }
  form.classList.add('hidden');
  panel.classList.remove('hidden');
  try {
    const memberships = await auth.listMyOrganizations();
    const active = memberships.filter((item) => item.status === 'active' && item.organizations);
    if (!active.length) {
      openAppButton?.classList.add('hidden');
      sessionInfo.textContent = 'Sesión iniciada, pero esta cuenta no tiene una organización activa. Solicita al administrador que revise tu membresía.';
      show('Acceso autenticado; membresía pendiente de revisión.', 'error');
      return false;
    }
    sessionInfo.textContent = 'Identidad verificada: ' + user.email + '\nOrganización(es): ' +
      active.map((item) => item.organizations.name).join(', ');
    usersLink?.classList.add('hidden');
    for (const membership of active) {
      const { data: grants, error: grantError } = await client.from('member_privileges')
        .select('module_key,can_manage')
        .eq('organization_id', membership.organization_id)
        .eq('user_id', user.id).eq('module_key', '*').eq('can_manage', true);
      if (grantError) throw grantError;
      if (grants?.length) { usersLink?.classList.remove('hidden'); break; }
    }
    openAppButton?.classList.remove('hidden');
    show('Inicio de sesión correcto. La conexión de los módulos aún está desactivada para proteger los datos existentes.', 'ok');
    return true;
  } catch (error) {
    sessionInfo.textContent = 'No se pudo verificar la membresía de la organización.';
    show(safeError(error), 'error');
    return false;
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginButton.disabled = true;
  show('Verificando credenciales…');
  try {
    const result = await auth.signIn($('email').value, $('password').value);
    $('password').value = '';
    const hasAccess = await renderSession(result.user);
    if (hasAccess) window.location.replace(new URL('./index.html', window.location.href).href);
  } catch (error) {
    $('password').value = '';
    show(safeError(error), 'error');
  } finally {
    loginButton.disabled = false;
  }
});

const forgotButton = $('forgotButton');
forgotButton.addEventListener('click', async () => {
  forgotButton.disabled = true;
  show('Preparando la recuperación de contraseña…');
  try {
    // A logged-in device can use its verified session email. A new device
    // has no session, so use the email typed into the sign-in form instead.
    let email = verifiedUserEmail || $('email').value.trim();
    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw sessionError;
    if (sessionData.session) {
      const { data, error } = await client.auth.getUser();
      if (!error && data.user?.email) email = data.user.email;
    }
    if (!email) {
      show('Escribe el correo electrónico de tu cuenta para recuperar la contraseña.', 'error');
      return;
    }
    verifiedUserEmail = email;
    await auth.requestPasswordReset(email, new URL('./acceso.html', window.location.href).href);
    show('Solicitud enviada. Revisa la bandeja de entrada y la carpeta de correo no deseado. Abre el enlace desde este dispositivo para crear tu nueva contraseña.', 'ok');
  } catch (error) {
    show('No se pudo enviar la solicitud: ' + safeError(error), 'error');
  } finally {
    forgotButton.disabled = false;
  }
});

recoveryForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = $('newPassword').value;
  if (password.length < 10) { show('La contraseña debe tener al menos 10 caracteres.', 'error'); return; }
  if (password !== $('confirmPassword').value) { show('Las contraseñas no coinciden.', 'error'); return; }
  try {
    const { data: sessionData, error: sessionError } = await client.auth.getSession();
    if (sessionError) throw sessionError;
    if (!sessionData.session) throw new Error('El enlace de recuperación ya no es válido. Solicita uno nuevo desde esta pantalla.');
    const { data: verified, error: verifyError } = await client.auth.getUser();
    if (verifyError || !verified.user) throw verifyError || new Error('No se pudo verificar la sesión de recuperación.');
    const { data, error } = await client.auth.updateUser({ password });
    if (error) throw error;
    recoveryForm.classList.add('hidden');
    recoveryForm.reset();
    show('Contraseña actualizada correctamente. Abriendo Mi Agenda…', 'ok');
    const hasAccess = await renderSession(data.user || verified.user);
    if (hasAccess) window.location.replace(new URL('./index.html', window.location.href).href);
  } catch (error) { show(safeError(error), 'error'); }
});

openAppButton?.addEventListener('click', () => window.location.replace(new URL('./index.html', window.location.href).href));

$('signOutButton').addEventListener('click', async () => {
  try {
    await auth.signOut();
    await renderSession(null);
    show('Sesión cerrada en este dispositivo.', 'ok');
  } catch (error) { show(safeError(error), 'error'); }
});

// Subscribe before restoring the session. Supabase can emit PASSWORD_RECOVERY
// while it processes the email link during client initialization; subscribing
// afterwards loses that event and leaves updateUser without a recovery session.
const authSubscription = auth.onSessionChange(({ event }) => {
  if (event === 'PASSWORD_RECOVERY' || (isPasswordRecoveryUrl && event === 'SIGNED_IN')) {
    showRecoveryForm();
  } else if (event === 'SIGNED_OUT') {
    recoveryForm.classList.add('hidden');
    void renderSession(null);
  }
});

const restored = await auth.restoreSession().catch((error) => {
  show(safeError(error), 'error');
  return { user: null };
});

// Some browsers finish parsing the recovery URL before this module subscribes.
// Check both the URL and the actual server-validated session as a fallback.
if (isPasswordRecoveryUrl) {
  const { data: recoverySession, error: recoverySessionError } = await client.auth.getSession();
  if (recoverySessionError) {
    show(safeError(recoverySessionError), 'error');
  } else if (recoverySession.session) {
    showRecoveryForm();
    // Remove one-time tokens from the address bar only after Supabase has
    // consumed the callback and a valid session is present.
    window.history.replaceState({}, document.title, window.location.pathname);
  } else {
    show('El enlace de recuperación venció o ya fue utilizado. Solicita uno nuevo e inténtalo otra vez.', 'error');
  }
} else {
  const hasRestoredAccess = await renderSession(restored.user);
  if (restored.user && hasRestoredAccess) {
    window.location.replace(new URL('./index.html', window.location.href).href);
  }
}
