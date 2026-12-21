-- The WhatsApp invitation Edge Function checks existing organization members
-- using the service_role client. Grant only the required read permission.
GRANT SELECT ON TABLE public.organization_members TO service_role;
