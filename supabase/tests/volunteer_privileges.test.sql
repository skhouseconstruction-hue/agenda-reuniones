begin;
select plan(5);
select has_table('public','member_function_privileges','function privilege table exists');
select ok(
  (select c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname='public' and c.relname='member_function_privileges'),
  'RLS is enabled on function privileges'
);
select ok(
  has_table_privilege('authenticated','public.member_function_privileges','SELECT')
  and has_table_privilege('authenticated','public.member_function_privileges','INSERT')
  and has_table_privilege('authenticated','public.member_function_privileges','UPDATE')
  and has_table_privilege('authenticated','public.member_function_privileges','DELETE'),
  'authenticated role has table grants required for RLS'
);
select ok(
  exists(select 1 from pg_policies where schemaname='public' and tablename='member_function_privileges'
    and policyname='member_function_privileges_admin_insert'),
  'only the administrator policy controls privilege grants'
);
select ok(
  exists(select 1 from pg_constraint where conrelid='public.member_function_privileges'::regclass
    and pg_get_constraintdef(oid) like '%hombre_clave%'),
  'only the confirmed Hombre clave function privilege is currently accepted'
);
select * from finish();
rollback;
