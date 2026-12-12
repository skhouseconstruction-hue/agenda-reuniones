# Supabase synchronization foundation

This folder is a **staging foundation only**. It does not connect the current browser app,
does not upload existing local data, and does not change the stable `main` branch.

## Design

- Supabase Auth identifies each signed-in user.
- PostgreSQL stores shared records in `public.app_records`, partitioned by organization and module.
- `member_privileges` represents the privileges configured on each volunteer's record.
- `private.has_module_permission()` is used by Row Level Security (RLS), so permissions are enforced in PostgreSQL, not only in the UI. It lives outside the exposed Data API schema; authenticated policy evaluation is granted explicitly.
- `sync_changes` records insert/update/delete operations for later incremental synchronization.
- Realtime publishes `sync_changes`, an append-only change log containing organization, module, record key, operation, and version. Clients subscribe only after authenticating.
- The adapter listens to `sync_changes` rather than raw row DELETE payloads, which may omit module metadata.
- Existing localStorage and IndexedDB remain untouched until a separate, reviewed migration/import workflow is implemented.

## Important setup boundary

The first organization and its first administrator must be provisioned by a trusted owner through the Supabase SQL Editor or a secure server-side administrative process. Never expose a Supabase `service_role` key in browser code, GitHub, or chat.

After creating an Auth user in Supabase Dashboard, replace the placeholders below in the SQL Editor to create the organization and assign the first administrator. Run this only once in a new, empty Supabase project:

```sql
do $bootstrap$
declare
  v_user_id uuid := 'REPLACE_WITH_AUTH_USER_UUID'::uuid;
  v_org_id uuid;
begin
  insert into public.organizations (name)
  values ('Agenda-Reuniones')
  returning id into v_org_id;

  insert into public.organization_members (organization_id, user_id, status)
  values (v_org_id, v_user_id, 'active');

  insert into public.member_privileges (
    organization_id, user_id, module_key,
    can_view, can_create, can_update, can_delete, can_manage
  ) values (
    v_org_id, v_user_id, '*', true, true, true, true, true
  );
end
$bootstrap$;
```

Use the exact Auth user UUID from Authentication > Users. Do not paste passwords or secret keys into this repository.

## Migration and validation

The initial schema and two hardening migrations have been applied to the dedicated Supabase project **Agenda-Reuniones** (`rnnheugkxqjksrdigocs`) after local PostgreSQL, pgTAP, browser, and storage regression checks passed. The remote project was verified empty before the initial migration. All six application tables now have RLS enabled; trigger-only SECURITY DEFINER functions cannot be invoked by API roles, and the permission helper is kept in the non-exposed `private` schema.

This does **not** connect the current app, provision an organization or administrator, import local records, configure Storage, or deploy application code. A remaining security advisory concerns Supabase's pre-existing platform-managed `public.rls_auto_enable()` event-trigger function; it was not modified as part of this app migration.

With Supabase CLI installed:

```sh
supabase start
supabase db reset
supabase test db
```

Do not connect the application, import user data, or enable production synchronization until:
1. the schema and RLS policies have been reviewed against the real module and volunteer privilege catalog;
2. the first administrator is provisioned through a trusted owner-only process;
3. backups and a rollback plan exist for the local-data import;
4. the app adapter, authentication flow, and local-data import have been implemented and tested separately.

## Isolated authentication adapter (not connected to the app)

`supabase/auth.mjs` exports `createAgendaAuth({ client })`. It prepares password sign-in, SDK session restoration, auth-state subscription/unsubscription, local-device sign-out, and listing active organization memberships through RLS. Supabase JS owns session persistence and token refresh; the app must not copy tokens into its own storage. The module is not imported by the current app. Account creation/invitations and password-reset email requests are prepared with HTTPS-only redirect validation; the app's recovery screen and redirect configuration remain unimplemented and must be designed before production use. Automated mock tests run with `node --test supabase/auth.test.mjs`.

## Isolated client adapter (not connected to the app)

`supabase/adapter.js` exports `createAgendaSyncAdapter({ client, organizationId })`. It expects an already configured Supabase JS client using only the public publishable/anon key. It provides:

- `pullModule(moduleKey, { since, limit })` for bounded reads.
- `pullChanges({ afterId, limit })` for incremental change-log paging, including deletion markers.
- `createRecord(moduleKey, recordKey, data)` for INSERT only; it requires the database `can_create` privilege.
- `updateRecord(moduleKey, recordKey, data)` for UPDATE only; it requires the database `can_update` privilege and cannot create a missing record.
- `removeRecord(moduleKey, recordKey)` for deletion; it requires the database `can_delete` privilege.
- `subscribeModule(moduleKey, onChange, channelName)` for Realtime notifications from the complete `sync_changes` log, including deletions.
- `unsubscribe(subscription)` for cleanup.

Creation and editing deliberately use separate SQL operations. The former upsert behavior was removed because PostgreSQL upsert may require both INSERT and UPDATE privileges, incorrectly coupling independent volunteer privileges. The adapter never retries an INSERT as an UPDATE or the reverse. RLS errors are returned to the caller.

The adapter is deliberately not imported by `index.html` or any current application entry point. It does not create a client, manage credentials, migrate local data, or bypass RLS. Every read/write is scoped to the supplied organization ID, but the database policies—not this client-side filter—are the security boundary. The application must authenticate first and must not allow an untrusted user to choose an arbitrary organization ID.

Adapter mock regression tests run with `node --test supabase/adapter.test.mjs`.

## Local-data inventory and migration boundary

See [DATA_INVENTORY.md](./DATA_INVENTORY.md) for the preliminary inventory of local JSON stores and IndexedDB attachment databases, plus the staged import safeguards. The inventory is not permission to migrate data; each module's record shape, privacy scope, and privilege mapping must be reviewed first.

## Module and privacy mapping

See [MODULE_MAPPING.md](./MODULE_MAPPING.md) for the source-grounded module catalog, proposed stable keys, record identity rules, privacy boundaries, and the Voluntarios/Privilegios integration gap found in the current `main` source. Do not import modules marked pending or private until their scope and RLS model are approved.

## Still to implement

- Integrate the isolated `supabase/adapter.js` module after authentication, organization selection, and data-shape mapping are reviewed.
- Login, logout, session restoration, organization selection, and invitation flow.
- Mapping each existing Agenda-Reuniones module and its current local data shape to stable module keys.
- Conflict handling and safe incremental pull/push using `sync_changes`.
- A one-time, idempotent import with backup and per-record reconciliation.
- Private Storage buckets and file policies for IndexedDB attachments.
- User management interface and fine-grained module privilege mapping.
- End-to-end remote authorization, browser regression, and load tests.

The current schema is a foundation, not a production-ready deployment. No claim is made that it has passed remote or concurrent-load testing.
