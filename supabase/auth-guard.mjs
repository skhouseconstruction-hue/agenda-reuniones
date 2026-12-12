import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './public-config.mjs';

const accessUrl = new URL('./acceso.html', window.location.href);
const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

try {
  const { data, error } = await client.auth.getSession();
  if (error || !data.session?.user?.id) {
    window.location.replace(accessUrl.href);
  } else {
    const { data: memberships, error: membershipError } = await client
      .from('organization_members')
      .select('organization_id, status')
      .eq('user_id', data.session.user.id)
      .eq('status', 'active');
    if (membershipError || !memberships?.length) {
      window.location.replace(accessUrl.href);
    } else {
      document.documentElement.classList.remove('auth-pending');
    }
  }
} catch {
  window.location.replace(accessUrl.href);
}
