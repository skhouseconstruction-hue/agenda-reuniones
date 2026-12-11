begin;

select plan(12);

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
  not has_table_privilege('anon', 'public.app_records', 'SELECT'),
  'anonymous users cannot read synchronized records'
);

select ok(
  has_table_privilege('authenticated', 'public.app_records', 'SELECT'),
  'authenticated role has the table grant required for RLS evaluation'
);

select ok(
  not has_function_privilege('anon', 'public.has_module_permission(uuid,text,text)', 'EXECUTE'),
  'anonymous users cannot call the permission helper'
);

select ok(
  has_function_privilege('authenticated', 'public.has_module_permission(uuid,text,text)', 'EXECUTE'),
  'authenticated policies can call the permission helper'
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

select * from finish();
rollback;
