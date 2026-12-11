begin;

select plan(28);

select has_table('public', 'organizations', 'organizations table exists');
select has_table('public', 'profiles', 'profiles table exists');
select has_table('public', 'organization_members', 'organization memberships table exists');
select has_table('public', 'member_privileges', 'volunteer privilege table exists');
select has_table('public', 'app_records', 'central synchronized records table exists');
select has_table('public', 'sync_changes', 'incremental sync change log exists');

select ok(
  (select bool_and(c.relrowsecurity)
   from pg_class c
   join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relname in ('organizations','profiles','organization_members','member_privileges','app_records','sync_changes')),
  'RLS is enabled on every application table'
);

select ok(
  exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'sync_changes'
  ),
  'the realtime publication includes the complete change log'
);

select ok(
  not has_table_privilege('anon', 'public.app_records', 'SELECT'),
  'anonymous users cannot read synchronized records'
);

select ok(
  has_table_privilege('authenticated', 'public.app_records', 'SELECT'),
  'authenticated role has the table grant required for RLS evaluation'
);

select ok(
  not has_function_privilege('anon', 'private.has_module_permission(uuid,text,text)', 'EXECUTE'),
  'anonymous users cannot call the permission helper'
);

select ok(
  has_function_privilege('authenticated', 'private.has_module_permission(uuid,text,text)', 'EXECUTE'),
  'authenticated policies can call the permission helper'
);

select ok(
  to_regprocedure('public.has_module_permission(uuid,text,text)') is null,
  'the permission helper is not exposed in the public API schema'
);

select ok(
  not has_function_privilege('anon', 'public.capture_sync_change()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.capture_sync_change()', 'EXECUTE'),
  'sync trigger function cannot be invoked through the Data API'
);

select ok(
  not has_function_privilege('anon', 'public.create_profile_for_auth_user()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.create_profile_for_auth_user()', 'EXECUTE'),
  'auth profile trigger function cannot be invoked through the Data API'
);

select ok(
  exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'app_records'
      and policyname = 'app_records_update_by_module_privilege'
  ),
  'record updates are protected by a module privilege policy'
);

-- Behavioral RLS checks: a signed-in volunteer sees only modules explicitly
-- granted on their volunteer privilege record.
insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values (
  '10000000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'rls-volunteer@example.invalid', '',
  now(), '{"provider":"email","providers":["email"]}'::jsonb,
  '{"display_name":"RLS Test Volunteer"}'::jsonb, now(), now()
);

insert into public.organizations (id, name)
values ('20000000-0000-4000-8000-000000000001', 'RLS Test Organization');

insert into public.organization_members (organization_id, user_id, status)
values (
  '20000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',
  'active'
);

insert into public.member_privileges (
  organization_id, user_id, module_key, can_view, can_create, can_update, can_delete
) values (
  '20000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000001',
  'events', true, true, true, true
);

insert into public.app_records (organization_id, module_key, record_key, data)
values
  ('20000000-0000-4000-8000-000000000001', 'events', 'visible-event', '{"title":"Visible"}'),
  ('20000000-0000-4000-8000-000000000001', 'volunteers', 'hidden-volunteer', '{"name":"Hidden"}');

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);

select is(
  (select count(*)::integer from public.app_records),
  1,
  'a volunteer can read the module explicitly granted to them'
);

select is(
  (select count(*)::integer from public.app_records where module_key = 'volunteers'),
  0,
  'a volunteer cannot read a module without the matching privilege'
);

select is(
  (select count(*)::integer from public.organizations),
  1,
  'a volunteer can see their own organization only'
);

select throws_ok(
  $sql$insert into public.member_privileges (
    organization_id, user_id, module_key, can_view, can_create, can_update, can_delete, can_manage
  ) values (
    '20000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000001',
    'volunteers', true, true, true, true, true
  )$sql$,
  '42501',
  'new row violates row-level security policy for table "member_privileges"',
  'a volunteer cannot grant privileges to themselves'
);

select throws_ok(
  $sql$insert into public.organization_members (organization_id, user_id, status)
  values (
    '20000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000002',
    'active'
  )$sql$,
  '42501',
  'new row violates row-level security policy for table "organization_members"',
  'a volunteer cannot add members without organization administrator privilege'
);

select ok(
  private.has_module_permission(
    '20000000-0000-4000-8000-000000000001',
    'events',
    'create'
  ),
  'the volunteer fixture has the create privilege according to the database helper'
);

insert into public.app_records (organization_id, module_key, record_key, data)
select '20000000-0000-4000-8000-000000000001', 'events', 'created-event', '{}'::jsonb
where private.has_module_permission(
  '20000000-0000-4000-8000-000000000001',
  'events',
  'create'
);

select is(
  (select count(*)::integer from public.app_records where module_key = 'events' and record_key = 'created-event'),
  1,
  'a volunteer can create a record in an authorized module'
);

select throws_ok(
  $sql$insert into public.app_records (organization_id, module_key, record_key, data)
    values ('20000000-0000-4000-8000-000000000001', 'volunteers', 'forbidden-create', '{}'::jsonb)$sql$,
  '42501',
  'new row violates row-level security policy for table "app_records"',
  'a volunteer cannot create a record without the module privilege'
);

update public.app_records
set data = '{"title":"Updated"}'::jsonb
where organization_id = '20000000-0000-4000-8000-000000000001'
  and module_key = 'events'
  and record_key = 'visible-event';

select is(
  (select data ->> 'title' from public.app_records where module_key = 'events' and record_key = 'visible-event'),
  'Updated',
  'a volunteer can update a record in an authorized module'
);

update public.app_records
set data = '{"name":"Should not change"}'::jsonb
where organization_id = '20000000-0000-4000-8000-000000000001'
  and module_key = 'volunteers'
  and record_key = 'hidden-volunteer';

select is(
  (select data ->> 'name' from public.app_records where module_key = 'volunteers' and record_key = 'hidden-volunteer'),
  null,
  'a volunteer cannot update a record without the module privilege'
);

delete from public.app_records
where organization_id = '20000000-0000-4000-8000-000000000001'
  and module_key = 'events'
  and record_key = 'created-event';

select is(
  (select count(*)::integer from public.app_records where module_key = 'events' and record_key = 'created-event'),
  0,
  'a volunteer can delete a record in an authorized module'
);

delete from public.app_records
where organization_id = '20000000-0000-4000-8000-000000000001'
  and module_key = 'volunteers'
  and record_key = 'hidden-volunteer';

reset role;

select is(
  (select count(*)::integer from public.app_records where module_key = 'volunteers' and record_key = 'hidden-volunteer'),
  1,
  'a volunteer cannot delete a record without the module privilege'
);

select * from finish();
rollback;
