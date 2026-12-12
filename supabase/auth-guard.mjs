import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { createAgendaAuth } from './auth.mjs';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './public-config.mjs';

const accessUrl = new URL('./acceso.html', window.location.href);
const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});
const auth = createAgendaAuth({ client });

try {
  const { user } = await auth.restoreSession();
  if (!user?.id) {
    window.location.replace(accessUrl.href);
  } else {
    const memberships = await auth.listMyOrganizations();
    const hasActiveMembership = memberships.some(
      (item) => item.status === 'active' && item.organizations
    );
    if (!hasActiveMembership) {
      window.location.replace(accessUrl.href);
    } else {
      document.documentElement.classList.remove('auth-pending');
    }
  }
} catch {
  window.location.replace(accessUrl.href);
}
