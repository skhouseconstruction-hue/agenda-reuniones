-- RLS policies still call this helper, but the Data API must not expose it as RPC.
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

alter function public.has_module_permission(uuid, text, text) set schema private;

revoke all on function private.has_module_permission(uuid, text, text) from public, anon;
grant execute on function private.has_module_permission(uuid, text, text) to authenticated;
