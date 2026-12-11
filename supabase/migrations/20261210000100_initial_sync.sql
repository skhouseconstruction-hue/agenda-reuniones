-- Agenda-Reuniones: foundation for centralized multi-device synchronization.
-- This migration is intentionally additive and does not modify browser storage.

create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 160),
  created_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.organization_members (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'active' check (status in ('active', 'invited', 'suspended')),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  primary key (organization_id, user_id)
);

-- Privileges are configured on each volunteer's record. A '*' module with
-- can_manage=true is the explicit organization-administrator grant.
create table if not exists public.member_privileges (
  organization_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  module_key text not null check (length(trim(module_key)) between 1 and 100),
  can_view boolean not null default false,
  can_create boolean not null default false,
  can_update boolean not null default false,
  can_delete boolean not null default false,
  can_manage boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  primary key (organization_id, user_id, module_key),
  foreign key (organization_id, user_id)
    references public.organization_members(organization_id, user_id) on delete cascade
);

create table if not exists public.app_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  module_key text not null check (length(trim(module_key)) between 1 and 100),
  record_key text not null check (length(trim(record_key)) between 1 and 180),
  data jsonb not null default '{}'::jsonb,
  version bigint not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  unique (organization_id, module_key, record_key)
);

create index if not exists app_records_org_module_updated_idx
  on public.app_records (organization_id, module_key, updated_at desc);
create index if not exists app_records_org_module_key_idx
  on public.app_records (organization_id, module_key, record_key);

create table if not exists public.sync_changes (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  module_key text not null,
  record_key text not null,
  operation text not null check (operation in ('insert', 'update', 'delete')),
  record_version bigint not null,
  changed_at timestamptz not null default now(),
  changed_by uuid references auth.users(id) on delete set null
);

create index if not exists sync_changes_org_cursor_idx
  on public.sync_changes (organization_id, id);

create or replace function public.touch_profile_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.create_profile_for_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'display_name', new.raw_user_meta_data ->> 'full_name', '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
  after insert on auth.users
  for each row execute function public.create_profile_for_auth_user();

drop trigger if exists profiles_touch_updated_at on public.profiles;
create trigger profiles_touch_updated_at
  before update on public.profiles
  for each row execute function public.touch_profile_updated_at();

create or replace function public.has_module_permission(
  p_organization_id uuid,
  p_module_key text,
  p_action text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members as m
    join public.member_privileges as p
      on p.organization_id = m.organization_id
     and p.user_id = m.user_id
    where m.organization_id = p_organization_id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
      and (p.module_key = p_module_key or p.module_key = '*')
      and case p_action
        when 'view' then p.can_view or p.can_manage
        when 'create' then p.can_create or p.can_manage
        when 'update' then p.can_update or p.can_manage
        when 'delete' then p.can_delete or p.can_manage
        when 'manage' then p.can_manage
        else false
      end
  );
$$;

revoke all on function public.has_module_permission(uuid, text, text) from public, anon;
grant execute on function public.has_module_permission(uuid, text, text) to authenticated;

create or replace function public.prepare_app_record_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.version := 1;
    new.created_at := now();
    new.updated_at := now();
    new.updated_by := auth.uid();
  else
    new.version := old.version + 1;
    new.created_at := old.created_at;
    new.updated_at := now();
    new.updated_by := auth.uid();
  end if;
  return new;
end;
$$;

drop trigger if exists app_records_prepare_write on public.app_records;
create trigger app_records_prepare_write
  before insert or update on public.app_records
  for each row execute function public.prepare_app_record_write();

create or replace function public.capture_sync_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_module text;
  v_key text;
  v_version bigint;
  v_operation text;
  v_actor uuid;
begin
  if tg_op = 'DELETE' then
    v_org := old.organization_id;
    v_module := old.module_key;
    v_key := old.record_key;
    v_version := old.version + 1;
    v_actor := auth.uid();
    v_operation := 'delete';
  else
    v_org := new.organization_id;
    v_module := new.module_key;
    v_key := new.record_key;
    v_version := new.version;
    v_actor := new.updated_by;
    v_operation := lower(tg_op);
  end if;

  insert into public.sync_changes (
    organization_id, module_key, record_key, operation, record_version, changed_by
  ) values (v_org, v_module, v_key, v_operation, v_version, v_actor);

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

drop trigger if exists app_records_capture_sync_change on public.app_records;
create trigger app_records_capture_sync_change
  after insert or update or delete on public.app_records
  for each row execute function public.capture_sync_change();

alter table public.organizations enable row level security;
alter table public.profiles enable row level security;
alter table public.organization_members enable row level security;
alter table public.member_privileges enable row level security;
alter table public.app_records enable row level security;
alter table public.sync_changes enable row level security;

revoke all on public.organizations, public.profiles, public.organization_members,
  public.member_privileges, public.app_records, public.sync_changes from anon, authenticated;

grant select on public.organizations to authenticated;
grant select, update on public.profiles to authenticated;
grant select, insert, update, delete on public.organization_members to authenticated;
grant select, insert, update, delete on public.member_privileges to authenticated;
grant select, insert, update, delete on public.app_records to authenticated;
grant select on public.sync_changes to authenticated;
grant usage, select on sequence public.sync_changes_id_seq to authenticated;

create policy organizations_read_for_members
  on public.organizations for select to authenticated
  using (
    exists (
      select 1 from public.organization_members m
      where m.organization_id = organizations.id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

create policy profiles_read_self_or_org_admin
  on public.profiles for select to authenticated
  using (
    id = (select auth.uid())
    or exists (
      select 1
      from public.organization_members mine
      join public.organization_members target
        on target.organization_id = mine.organization_id
      where mine.user_id = (select auth.uid())
        and mine.status = 'active'
        and target.user_id = profiles.id
        and target.status = 'active'
        and public.has_module_permission(mine.organization_id, '*', 'manage')
    )
  );

create policy profiles_update_self
  on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create policy organization_members_read_self_or_admin
  on public.organization_members for select to authenticated
  using (
    user_id = (select auth.uid())
    or public.has_module_permission(organization_id, '*', 'manage')
  );

create policy organization_members_admin_insert
  on public.organization_members for insert to authenticated
  with check (public.has_module_permission(organization_id, '*', 'manage'));

create policy organization_members_admin_update
  on public.organization_members for update to authenticated
  using (public.has_module_permission(organization_id, '*', 'manage'))
  with check (public.has_module_permission(organization_id, '*', 'manage'));

create policy organization_members_admin_delete
  on public.organization_members for delete to authenticated
  using (public.has_module_permission(organization_id, '*', 'manage'));

create policy member_privileges_read_self_or_admin
  on public.member_privileges for select to authenticated
  using (
    user_id = (select auth.uid())
    or public.has_module_permission(organization_id, '*', 'manage')
  );

create policy member_privileges_admin_insert
  on public.member_privileges for insert to authenticated
  with check (public.has_module_permission(organization_id, '*', 'manage'));

create policy member_privileges_admin_update
  on public.member_privileges for update to authenticated
  using (public.has_module_permission(organization_id, '*', 'manage'))
  with check (public.has_module_permission(organization_id, '*', 'manage'));

create policy member_privileges_admin_delete
  on public.member_privileges for delete to authenticated
  using (public.has_module_permission(organization_id, '*', 'manage'));

create policy app_records_read_by_module_privilege
  on public.app_records for select to authenticated
  using (public.has_module_permission(organization_id, module_key, 'view'));

create policy app_records_insert_by_module_privilege
  on public.app_records for insert to authenticated
  with check (public.has_module_permission(organization_id, module_key, 'create'));

create policy app_records_update_by_module_privilege
  on public.app_records for update to authenticated
  using (public.has_module_permission(organization_id, module_key, 'update'))
  with check (public.has_module_permission(organization_id, module_key, 'update'));

create policy app_records_delete_by_module_privilege
  on public.app_records for delete to authenticated
  using (public.has_module_permission(organization_id, module_key, 'delete'));

create policy sync_changes_read_by_module_privilege
  on public.sync_changes for select to authenticated
  using (public.has_module_permission(organization_id, module_key, 'view'));

-- Enable row-change subscriptions for the central records table.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'app_records'
  ) then
    alter publication supabase_realtime add table public.app_records;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'sync_changes'
  ) then
    alter publication supabase_realtime add table public.sync_changes;
  end if;
end;
$$;
