-- Central metadata for private attachment objects.
-- Files are immutable after upload; replace by uploading a new file ID.
begin;

create table if not exists public.record_attachments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  module_key text not null check (length(trim(module_key)) between 1 and 100),
  record_key text not null check (length(trim(record_key)) between 1 and 180),
  attachment_key text not null default 'default' check (attachment_key ~ '^[A-Za-z0-9_-]{1,120} check (file_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  bucket_id text not null default 'mi-agenda-private' check (bucket_id = 'mi-agenda-private'),
  object_path text not null unique,
  file_name text not null check (length(trim(file_name)) between 1 and 180),
  mime_type text not null default 'application/octet-stream',
  size_bytes bigint not null check (size_bytes >= 0 and size_bytes <= 52428800),
  last_modified bigint,
  uploaded_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (organization_id, module_key, record_key, attachment_key, file_id),
  foreign key (organization_id, module_key, record_key)
    references public.app_records(organization_id, module_key, record_key)
    on delete cascade
);

create index if not exists record_attachments_org_record_idx
  on public.record_attachments (organization_id, module_key, record_key, attachment_key, created_at);

alter table public.record_attachments enable row level security;
revoke all on public.record_attachments from anon, authenticated;
grant select, insert, delete on public.record_attachments to authenticated;

drop policy if exists record_attachments_read_by_module_permission on public.record_attachments;
create policy record_attachments_read_by_module_permission
  on public.record_attachments for select to authenticated
  using (private.has_module_permission(organization_id, module_key, 'view'));

drop policy if exists record_attachments_insert_by_module_permission on public.record_attachments;
create policy record_attachments_insert_by_module_permission
  on public.record_attachments for insert to authenticated
  with check (
    uploaded_by = (select auth.uid())
    and private.has_module_permission(organization_id, module_key, 'create')
  );

drop policy if exists record_attachments_delete_by_module_permission on public.record_attachments;
create policy record_attachments_delete_by_module_permission
  on public.record_attachments for delete to authenticated
  using (private.has_module_permission(organization_id, module_key, 'delete'));

insert into storage.buckets (id, name, public, file_size_limit)
values ('mi-agenda-private', 'mi-agenda-private', false, 52428800)
on conflict (id) do update
set public = false, file_size_limit = excluded.file_size_limit;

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
  and exists (
    select 1 from public.app_records r
    where r.organization_id = (storage.foldername(name))[1]::uuid
      and r.module_key = (storage.foldername(name))[2]
  )
);

drop policy if exists "Mi Agenda members can update authorized attachments" on storage.objects;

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
),
  file_id text not null check (file_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  bucket_id text not null default 'mi-agenda-private' check (bucket_id = 'mi-agenda-private'),
  object_path text not null unique,
  file_name text not null check (length(trim(file_name)) between 1 and 180),
  mime_type text not null default 'application/octet-stream',
  size_bytes bigint not null check (size_bytes >= 0 and size_bytes <= 52428800),
  last_modified bigint,
  uploaded_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (organization_id, module_key, record_key, file_id),
  foreign key (organization_id, module_key, record_key)
    references public.app_records(organization_id, module_key, record_key)
    on delete cascade
);

create index if not exists record_attachments_org_record_idx
  on public.record_attachments (organization_id, module_key, record_key, created_at);

alter table public.record_attachments enable row level security;
revoke all on public.record_attachments from anon, authenticated;
grant select, insert, delete on public.record_attachments to authenticated;

drop policy if exists record_attachments_read_by_module_permission on public.record_attachments;
create policy record_attachments_read_by_module_permission
  on public.record_attachments for select to authenticated
  using (private.has_module_permission(organization_id, module_key, 'view'));

drop policy if exists record_attachments_insert_by_module_permission on public.record_attachments;
create policy record_attachments_insert_by_module_permission
  on public.record_attachments for insert to authenticated
  with check (
    uploaded_by = (select auth.uid())
    and private.has_module_permission(organization_id, module_key, 'create')
  );

drop policy if exists record_attachments_delete_by_module_permission on public.record_attachments;
create policy record_attachments_delete_by_module_permission
  on public.record_attachments for delete to authenticated
  using (private.has_module_permission(organization_id, module_key, 'delete'));

insert into storage.buckets (id, name, public, file_size_limit)
values ('mi-agenda-private', 'mi-agenda-private', false, 52428800)
on conflict (id) do update
set public = false, file_size_limit = excluded.file_size_limit;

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
  and exists (
    select 1 from public.app_records r
    where r.organization_id = (storage.foldername(name))[1]::uuid
      and r.module_key = (storage.foldername(name))[2]
  )
);

drop policy if exists "Mi Agenda members can update authorized attachments" on storage.objects;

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
