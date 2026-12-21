-- Preserve deleted records as tombstones so every device can observe removals.
-- Additive only: no existing rows are removed and this migration is not applied to production here.
alter table public.app_records
  add column if not exists deleted_at timestamptz;

create index if not exists app_records_org_module_deleted_idx
  on public.app_records (organization_id, module_key, deleted_at, updated_at);

create or replace function public.capture_sync_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_operation text;
begin
  if tg_op = 'DELETE' then
    -- Retain compatibility for privileged maintenance deletes; application deletes
    -- must use deleted_at and the version-guarded adapter method.
    insert into public.sync_changes (
      organization_id, module_key, record_key, operation, record_version, changed_by
    ) values (
      old.organization_id, old.module_key, old.record_key, 'delete',
      old.version + 1, auth.uid()
    );
    return old;
  end if;

  if tg_op = 'UPDATE' and old.deleted_at is null and new.deleted_at is not null then
    v_operation := 'delete';
  elsif tg_op = 'INSERT' then
    v_operation := 'insert';
  else
    v_operation := 'update';
  end if;

  insert into public.sync_changes (
    organization_id, module_key, record_key, operation, record_version, changed_by
  ) values (
    new.organization_id, new.module_key, new.record_key, v_operation,
    new.version, new.updated_by
  );
  return new;
end;
$$;
