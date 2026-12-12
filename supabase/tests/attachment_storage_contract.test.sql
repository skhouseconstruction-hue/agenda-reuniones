begin;

select plan(8);

select has_table('public', 'record_attachments', 'central attachment metadata table exists');

select ok(
  (select relrowsecurity from pg_class where oid = 'public.record_attachments'::regclass),
  'RLS is enabled for attachment metadata'
);

select ok(
  not has_table_privilege('anon', 'public.record_attachments', 'SELECT'),
  'anonymous users cannot read attachment metadata'
);

select ok(
  has_table_privilege('authenticated', 'public.record_attachments', 'SELECT')
  and has_table_privilege('authenticated', 'public.record_attachments', 'INSERT')
  and has_table_privilege('authenticated', 'public.record_attachments', 'DELETE'),
  'authenticated role has only the table grants needed for RLS-protected attachment operations'
);

select ok(
  exists (
    select 1 from storage.buckets
    where id = 'mi-agenda-private' and public = false and file_size_limit = 52428800
  ),
  'attachment bucket is private and limited to 50 MB'
);

select ok(
  exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'Mi Agenda members can upload authorized attachments'
  )
  and exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'Mi Agenda members can read authorized attachments'
  )
  and exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'Mi Agenda members can delete authorized attachments'
  ),
  'private object storage has separate read, upload, and delete policies'
);

insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values (
  '10000000-0000-4000-8000-000000000011',
  'authenticated', 'authenticated', 'attachment-test@example.invalid', '',
  now(), '{"provider":"email","providers":["email"]}'::jsonb,
  '{"display_name":"Attachment Test"}'::jsonb, now(), now()
);

insert into public.organizations (id, name)
values ('20000000-0000-4000-8000-000000000011', 'Attachment Test Organization');

insert into public.organization_members (organization_id, user_id, status)
values (
  '20000000-0000-4000-8000-000000000011',
  '10000000-0000-4000-8000-000000000011',
  'active'
);

insert into public.member_privileges (
  organization_id, user_id, module_key, can_view, can_create, can_delete
) values (
  '20000000-0000-4000-8000-000000000011',
  '10000000-0000-4000-8000-000000000011',
  'agenda', true, true, true
);

insert into public.app_records (organization_id, module_key, record_key, data)
values (
  '20000000-0000-4000-8000-000000000011',
  'agenda', 'attachment-event', '{"title":"Attachment test"}'::jsonb
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000011', true);

insert into public.record_attachments (
  organization_id, module_key, record_key, attachment_key, file_id, object_path,
  file_name, mime_type, size_bytes
) values (
  '20000000-0000-4000-8000-000000000011',
  'agenda', 'attachment-event', 'weekImage', 'attachment-1',
  '20000000-0000-4000-8000-000000000011/agenda/6174746163686d656e742d6576656e74/attachment-1-notes.pdf',
  'notes.pdf', 'application/pdf', 1024
);

select is(
  (select count(*)::integer from public.record_attachments where file_id = 'attachment-1' and attachment_key = 'weekImage'),
  1,
  'a member with view/create privileges can register an attachment for an existing record'
);

delete from public.record_attachments where file_id = 'attachment-1';

select is(
  (select count(*)::integer from public.record_attachments where file_id = 'attachment-1'),
  0,
  'a member with delete privilege can remove the attachment metadata'
);

reset role;

select * from finish();
rollback;
