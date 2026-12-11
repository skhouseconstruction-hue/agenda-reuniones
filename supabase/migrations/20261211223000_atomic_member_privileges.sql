-- Save a member's module and functional privileges as one PostgreSQL transaction.
-- SECURITY INVOKER keeps table RLS policies authoritative.
-- Existing can_manage grants are intentionally preserved by conflict updates.
create or replace function public.save_member_privileges(
  p_organization_id uuid,
  p_user_id uuid,
  p_agenda jsonb,
  p_next_visit jsonb,
  p_hombre_clave boolean
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_module text;
  v_values jsonb;
  v_action text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if not private.has_module_permission(p_organization_id, '*', 'manage') then
    raise exception 'Organization administrator permission required' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.organization_members
    where organization_id = p_organization_id and user_id = p_user_id
  ) then
    raise exception 'Target member does not belong to this organization' using errcode = '23503';
  end if;

  foreach v_module in array array['agenda', 'next_visit'] loop
    v_values := case v_module
      when 'agenda' then p_agenda
      else p_next_visit
    end;

    if jsonb_typeof(v_values) is distinct from 'object' then
      raise exception 'Invalid permission object for module %', v_module using errcode = '22023';
    end if;

    foreach v_action in array array['can_view', 'can_create', 'can_update', 'can_delete'] loop
      if jsonb_typeof(v_values -> v_action) is distinct from 'boolean' then
        raise exception 'Permission % must be boolean for module %', v_action, v_module using errcode = '22023';
      end if;
    end loop;

    insert into public.member_privileges (
      organization_id, user_id, module_key,
      can_view, can_create, can_update, can_delete,
      updated_at, updated_by
    ) values (
      p_organization_id, p_user_id, v_module,
      (v_values ->> 'can_view')::boolean,
      (v_values ->> 'can_create')::boolean,
      (v_values ->> 'can_update')::boolean,
      (v_values ->> 'can_delete')::boolean,
      now(), auth.uid()
    )
    on conflict (organization_id, user_id, module_key) do update set
      can_view = excluded.can_view,
      can_create = excluded.can_create,
      can_update = excluded.can_update,
      can_delete = excluded.can_delete,
      updated_at = now(),
      updated_by = auth.uid();
  end loop;

  if p_hombre_clave then
    insert into public.member_function_privileges (
      organization_id, user_id, privilege_key, granted_by
    ) values (p_organization_id, p_user_id, 'hombre_clave', auth.uid())
    on conflict (organization_id, user_id, privilege_key) do nothing;
  else
    delete from public.member_function_privileges
    where organization_id = p_organization_id
      and user_id = p_user_id
      and privilege_key = 'hombre_clave';
  end if;
end;
$$;

revoke all on function public.save_member_privileges(uuid, uuid, jsonb, jsonb, boolean) from public, anon;
grant execute on function public.save_member_privileges(uuid, uuid, jsonb, jsonb, boolean) to authenticated;
