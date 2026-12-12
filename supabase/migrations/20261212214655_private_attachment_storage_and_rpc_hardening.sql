-- Private organization-scoped attachment storage. Trigger RPC grants are managed by their dedicated migration.
begin;

insert into storage.buckets (id, name, public, file_size_limit)
values ('mi-agenda-private', 'mi-agenda-private', false, 52428800)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit;

-- Object path format: <organization UUID>/<module key>/<record key>/<file name>
drop policy if exists "Mi Agenda members can read authorized attachments" on storage.objects;
create policy "Mi Agenda members can read authorized attachments"
on storage.objects for select to authenticated
using (
  bucket_id = 'mi-agenda-private'
  and cardinality(storage.foldername(name)) >= 3
  and (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  and private.has_module_permission((storage.foldername(name))[1]::uuid, (storage.foldername(name))[2], 'view')
);

drop policy if exists "Mi Agenda members can upload authorized attachments" on storage.objects;
create policy "Mi Agenda members can upload authorized attachments"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'mi-agenda-private'
  and cardinality(storage.foldername(name)) >= 3
  and (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  and private.has_module_permission((storage.foldername(name))[1]::uuid, (storage.foldername(name))[2], 'create')
);

drop policy if exists "Mi Agenda members can update authorized attachments" on storage.objects;
create policy "Mi Agenda members can update authorized attachments"
on storage.objects for update to authenticated
using (
  bucket_id = 'mi-agenda-private'
  and cardinality(storage.foldername(name)) >= 3
  and (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  and private.has_module_permission((storage.foldername(name))[1]::uuid, (storage.foldername(name))[2], 'update')
)
with check (
  bucket_id = 'mi-agenda-private'
  and cardinality(storage.foldername(name)) >= 3
  and (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  and private.has_module_permission((storage.foldername(name))[1]::uuid, (storage.foldername(name))[2], 'update')
);

drop policy if exists "Mi Agenda members can delete authorized attachments" on storage.objects;
create policy "Mi Agenda members can delete authorized attachments"
on storage.objects for delete to authenticated
using (
  bucket_id = 'mi-agenda-private'
  and cardinality(storage.foldername(name)) >= 3
  and (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  and private.has_module_permission((storage.foldername(name))[1]::uuid, (storage.foldername(name))[2], 'delete')
);

commit;
