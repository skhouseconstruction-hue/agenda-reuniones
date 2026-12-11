-- Trigger-only SECURITY DEFINER functions must not be callable through the Data API.
-- PostgreSQL invokes them through their attached triggers without caller EXECUTE grants.
revoke all on function public.capture_sync_change() from public, anon, authenticated;
revoke all on function public.create_profile_for_auth_user() from public, anon, authenticated;
