-- The invite-member Edge Function uses the service_role client to read
-- and create profile rows after validating the caller's membership and
-- administrator grant. Grant only the operations it needs.
GRANT SELECT, INSERT, UPDATE ON TABLE public.profiles TO service_role;
