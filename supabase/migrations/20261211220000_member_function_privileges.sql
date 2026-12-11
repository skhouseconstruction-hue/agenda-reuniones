-- Volunteer function privileges are distinct from module permissions.
-- Only the explicitly confirmed "Hombre clave" privilege is seeded here.
-- Additional privilege types must be reviewed before they are added.
create table if not exists public.member_function_privileges (
  organization_id uuid not null,
  user_id uuid not null,
  privilege_key text not null check (privilege_key in ('hombre_clave')),
  granted_at timestamptz not null default now(),
  granted_by uuid references auth.users(id) on delete set null,
  primary key (organization_id, user_id, privilege_key),
  foreign key (organization_id, user_id)
    references public.organization_members(organization_id, user_id) on delete cascade
);

alter table public.member_function_privileges enable row level security;
revoke all on public.member_function_privileges from anon, authenticated;
grant select, insert, update, delete on public.member_function_privileges to authenticated;

create policy member_function_privileges_read_self_or_admin
  on public.member_function_privileges for select to authenticated
  using (
    user_id = (select auth.uid())
    or private.has_module_permission(organization_id, '*', 'manage')
  );

create policy member_function_privileges_admin_insert
  on public.member_function_privileges for insert to authenticated
  with check (private.has_module_permission(organization_id, '*', 'manage'));

create policy member_function_privileges_admin_update
  on public.member_function_privileges for update to authenticated
  using (private.has_module_permission(organization_id, '*', 'manage'))
  with check (private.has_module_permission(organization_id, '*', 'manage'));

create policy member_function_privileges_admin_delete
  on public.member_function_privileges for delete to authenticated
  using (private.has_module_permission(organization_id, '*', 'manage'));
