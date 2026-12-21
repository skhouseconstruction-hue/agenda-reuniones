begin;
select plan(9);

select has_function(
  'public', 'save_member_module_privileges',
  array['uuid','uuid','jsonb'],
  'atomic privilege save RPC exists'
);
select ok(
  not has_function_privilege('anon', 'public.save_member_module_privileges(uuid,uuid,jsonb)', 'EXECUTE'),
  'anonymous users cannot execute the privilege save RPC'
);
select ok(
  has_function_privilege('authenticated', 'public.save_member_module_privileges(uuid,uuid,jsonb)', 'EXECUTE'),
  'authenticated users can call the privilege save RPC'
);

insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  ('31000000-0000-4000-8000-000000000001','authenticated','authenticated','priv-admin@example.invalid','',now(),
   '{"provider":"email","providers":["email"]}'::jsonb,'{"display_name":"Privilege Admin"}'::jsonb,now(),now()),
  ('31000000-0000-4000-8000-000000000002','authenticated','authenticated','priv-target@example.invalid','',now(),
   '{"provider":"email","providers":["email"]}'::jsonb,'{"display_name":"Privilege Target"}'::jsonb,now(),now()),
  ('31000000-0000-4000-8000-000000000003','authenticated','authenticated','priv-user@example.invalid','',now(),
   '{"provider":"email","providers":["email"]}'::jsonb,'{"display_name":"Privilege User"}'::jsonb,now(),now());

insert into public.organizations (id,name)
values ('32000000-0000-4000-8000-000000000001','Privilege Test Org');

insert into public.organization_members (organization_id,user_id,status) values
 ('32000000-0000-4000-8000-000000000001','31000000-0000-4000-8000-000000000001','active'),
 ('32000000-0000-4000-8000-000000000001','31000000-0000-4000-8000-000000000002','active'),
 ('32000000-0000-4000-8000-000000000001','31000000-0000-4000-8000-000000000003','active');

insert into public.member_privileges (
 organization_id,user_id,module_key,can_manage
) values (
 '32000000-0000-4000-8000-000000000001',
 '31000000-0000-4000-8000-000000000001','*',true
);

set local role authenticated;
select set_config('request.jwt.claim.sub','31000000-0000-4000-8000-000000000001',true);

select public.save_member_module_privileges(
 '32000000-0000-4000-8000-000000000001',
 '31000000-0000-4000-8000-000000000002',
 '[
   {"module_key":"agenda","can_view":true,"can_create":true,"can_update":false,"can_delete":false},
   {"module_key":"next_visit","can_view":true,"can_create":false,"can_update":true,"can_delete":false}
 ]'::jsonb
);

select is(
 (select count(*)::integer from public.member_privileges
  where organization_id='32000000-0000-4000-8000-000000000001'
    and user_id='31000000-0000-4000-8000-000000000002'
    and module_key in ('agenda','next_visit')),
 2,
 'administrator saves both allowed module grants in one call'
);
select ok(
 (select can_view and can_create and not can_update and not can_delete
  from public.member_privileges
  where organization_id='32000000-0000-4000-8000-000000000001'
    and user_id='31000000-0000-4000-8000-000000000002' and module_key='agenda'),
 'agenda action flags are persisted accurately'
);
select ok(
 (select can_view and not can_create and can_update and not can_delete
  from public.member_privileges
  where organization_id='32000000-0000-4000-8000-000000000001'
    and user_id='31000000-0000-4000-8000-000000000002' and module_key='next_visit'),
 'next visit action flags are persisted accurately'
);

select set_config('request.jwt.claim.sub','31000000-0000-4000-8000-000000000003',true);
select throws_ok(
 $sql$select public.save_member_module_privileges(
  '32000000-0000-4000-8000-000000000001',
  '31000000-0000-4000-8000-000000000002',
  '[]'::jsonb
 )$sql$,
 '42501',
 'Organization administrator permission required',
 'non-administrators cannot assign module privileges'
);

select set_config('request.jwt.claim.sub','31000000-0000-4000-8000-000000000001',true);
select throws_ok(
 $sql$select public.save_member_module_privileges(
  '32000000-0000-4000-8000-000000000001',
  '31000000-0000-4000-8000-000000000002',
  '[{"module_key":"service","can_view":true,"can_create":false,"can_update":false,"can_delete":false}]'::jsonb
 )$sql$,
 '22023',
 'Module is not enabled for organization assignment: service',
 'private or unclassified modules are rejected by the database'
);
select is(
 (select count(*)::integer from public.member_privileges
  where organization_id='32000000-0000-4000-8000-000000000001'
    and user_id='31000000-0000-4000-8000-000000000002'
    and module_key in ('agenda','next_visit')),
 2,
 'failed validation leaves the previously saved grants unchanged'
);

select * from finish();
rollback;
