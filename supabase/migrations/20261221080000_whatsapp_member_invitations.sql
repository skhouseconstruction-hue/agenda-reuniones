-- One-time WhatsApp invitations. Tokens are stored only as SHA-256 hashes.
create table if not exists public.member_invitations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  email text not null check (length(email) between 3 and 254),
  display_name text not null check (length(trim(display_name)) between 1 and 120),
  token_hash text not null unique check (length(token_hash) = 64),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  accepted_user_id uuid references auth.users(id)
);
create index if not exists member_invitations_org_email_idx
  on public.member_invitations(organization_id, lower(email), created_at desc);
alter table public.member_invitations enable row level security;
revoke all on public.member_invitations from anon, authenticated;
grant select, insert, update, delete on public.member_invitations to service_role;

create or replace function public.accept_member_invitation(
  p_token_hash text,
  p_user_id uuid
) returns table(organization_id uuid, email text, display_name text)
language plpgsql
security definer
set search_path = ''
as $$
declare v_inv public.member_invitations%rowtype;
begin
  select * into v_inv from public.member_invitations
  where token_hash = p_token_hash
  for update;
  if not found or v_inv.used_at is not null or v_inv.expires_at <= now() then
    raise exception 'Invitation is invalid, expired, or already used';
  end if;
  if exists (select 1 from public.organization_members m
             where m.organization_id=v_inv.organization_id and m.user_id=p_user_id) then
    raise exception 'This account is already a member';
  end if;
  insert into public.profiles(id, display_name)
  values (p_user_id, v_inv.display_name)
  on conflict (id) do update set display_name=excluded.display_name;
  insert into public.organization_members(organization_id,user_id,status,created_by)
  values (v_inv.organization_id,p_user_id,'active',v_inv.created_by);
  update public.member_invitations
    set used_at=now(), accepted_user_id=p_user_id
    where id=v_inv.id;
  return query select v_inv.organization_id,v_inv.email,v_inv.display_name;
end;
$$;
revoke all on function public.accept_member_invitation(text,uuid) from public, anon, authenticated;
grant execute on function public.accept_member_invitation(text,uuid) to service_role;
