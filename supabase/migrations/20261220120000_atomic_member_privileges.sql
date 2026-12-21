-- Atomically replace only the organization-configurable privilege grants.
create or replace function public.save_member_module_privileges(
  p_organization_id uuid,
  p_user_id uuid,
  p_privileges jsonb
)
returns void
language plpgsql
security invoker
set search_path = pg_catalog, public, private
as $function$
declare
  item jsonb;
  key_name text;
  module_name text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if not private.has_module_permission(p_organization_id, '*', 'manage') then
    raise exception 'Organization administrator permission required' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.organization_members
    where organization_id = p_organization_id
      and user_id = p_user_id
      and status = 'active'
  ) then
    raise exception 'Target user is not an active organization member' using errcode = '22023';
  end if;

  if jsonb_typeof(p_privileges) is distinct from 'array' then
    raise exception 'Privileges must be a JSON array' using errcode = '22023';
  end if;

  for item in select value from jsonb_array_elements(p_privileges)
  loop
    if jsonb_typeof(item) <> 'object' then
      raise exception 'Each privilege must be an object' using errcode = '22023';
    end if;
    for key_name in select jsonb_object_keys(item)
    loop
      if key_name not in ('module_key','can_view','can_create','can_update','can_delete') then
        raise exception 'Unsupported privilege field: %', key_name using errcode = '22023';
      end if;
    end loop;
    module_name := item ->> 'module_key';
    if module_name not in ('agenda','next_visit') then
      raise exception 'Module is not enabled for organization assignment: %', module_name using errcode = '22023';
    end if;
    if (select count(*) from jsonb_object_keys(item)) <> 5
       or jsonb_typeof(item -> 'can_view') <> 'boolean'
       or jsonb_typeof(item -> 'can_create') <> 'boolean'
       or jsonb_typeof(item -> 'can_update') <> 'boolean'
       or jsonb_typeof(item -> 'can_delete') <> 'boolean' then
      raise exception 'Privilege fields must contain four boolean actions' using errcode = '22023';
    end if;
  end loop;

  if (
    select count(*) <> count(distinct value ->> 'module_key')
    from jsonb_array_elements(p_privileges)
  ) then
    raise exception 'Duplicate module privilege entries are not allowed' using errcode = '22023';
  end if;

  delete from public.member_privileges
  where organization_id = p_organization_id
    and user_id = p_user_id
    and module_key in ('agenda','next_visit');

  insert into public.member_privileges (
    organization_id, user_id, module_key,
    can_view, can_create, can_update, can_delete, updated_by
  )
  select p_organization_id, p_user_id, x.module_key,
         x.can_view, x.can_create, x.can_update, x.can_delete, auth.uid()
  from jsonb_to_recordset(p_privileges) as x(
    module_key text,
    can_view boolean,
    can_create boolean,
    can_update boolean,
    can_delete boolean
  )
  where x.can_view or x.can_create or x.can_update or x.can_delete;
end;
$function$;

revoke all on function public.save_member_module_privileges(uuid, uuid, jsonb) from public, anon;
grant execute on function public.save_member_module_privileges(uuid, uuid, jsonb) to authenticated;
