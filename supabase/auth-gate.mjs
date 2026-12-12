import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './public-config.mjs';

// Verifica la sesión en el mismo origen antes de permitir el acceso a los módulos.
const overlay = document.createElement('div');
overlay.id = 'agendaAuthGate';
overlay.setAttribute('role', 'status');
overlay.setAttribute('aria-live', 'polite');
overlay.textContent = 'Verificando tu sesión…';
Object.assign(overlay.style, {position:'fixed',inset:'0',zIndex:'2147483647',display:'grid',placeItems:'center',background:'#f3f6fb',color:'#17345f',font:'700 16px Arial,sans-serif'});
document.documentElement.append(overlay);

try {
  const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (!data.session?.user) {
    const returnTo = encodeURIComponent(window.location.pathname + window.location.search + window.location.hash);
    window.location.replace('./acceso.html?returnTo=' + returnTo);
  } else {
    overlay.remove();
  }
} catch (error) {
  overlay.textContent = 'No fue posible verificar tu sesión. Abre la pantalla de acceso e inténtalo nuevamente.';
  console.error('Agenda auth gate:', error);
}
