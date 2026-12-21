begin;
select plan(5);
select has_table('public','member_invitations','WhatsApp invitations table exists');
select ok((select relrowsecurity from pg_class where oid='public.member_invitations'::regclass),'RLS is enabled on invitation tokens');
select has_column('public','member_invitations','token_hash','Only token hashes are stored');
select has_function('public','accept_member_invitation',array['text','uuid'],'Atomic one-time acceptance function exists');
select ok(not has_table_privilege('anon','public.member_invitations','SELECT'),'Anonymous users cannot read invitation tokens');
select * from finish();
rollback;
