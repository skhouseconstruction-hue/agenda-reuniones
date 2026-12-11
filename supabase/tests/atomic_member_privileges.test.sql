begin;
select plan(4);

select has_function(
  'public',
  'save_member_privileges',
  array['uuid','uuid','jsonb','jsonb','boolean'],
  'atomic privilege save function exists'
);

select ok(
  exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'save_member_privileges'
      and p.prosecdef = false
  ),
  'RPC uses invoker security so row-level policies remain enforced'
);

select ok(
  has_function_privilege(
    'authenticated',
    'public.save_member_privileges(uuid,uuid,jsonb,jsonb,boolean)',
    'EXECUTE'
  ),
  'authenticated users can call the RPC subject to its administrator check'
);

select ok(
  not has_function_privilege(
    'anon',
    'public.save_member_privileges(uuid,uuid,jsonb,jsonb,boolean)',
    'EXECUTE'
  ),
  'anonymous users cannot call the RPC'
);

select * from finish();
rollback;
