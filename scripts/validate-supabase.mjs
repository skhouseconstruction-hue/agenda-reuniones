import { readFileSync } from 'node:fs';

const migration = readFileSync('supabase/migrations/20261210000100_initial_sync.sql', 'utf8');
const readme = readFileSync('supabase/README.md', 'utf8');
const tests = readFileSync('supabase/tests/foundation_contract.test.sql', 'utf8');
const triggerHardening = readFileSync('supabase/migrations/20261211212944_restrict_trigger_function_execution.sql', 'utf8');
const privateHelper = readFileSync('supabase/migrations/20261211213012_move_permission_helper_to_private_schema.sql', 'utf8');
const atomicPrivileges = readFileSync('supabase/migrations/20261220120000_atomic_member_privileges.sql', 'utf8');
const atomicPrivilegeTests = readFileSync('supabase/tests/atomic_member_privileges.test.sql', 'utf8');
const adapter = readFileSync('supabase/adapter.js', 'utf8');
const auth = readFileSync('supabase/auth.mjs', 'utf8');
const authTests = readFileSync('supabase/auth.test.mjs', 'utf8');
const adapterTests = readFileSync('supabase/adapter.test.mjs', 'utf8');

const required = [
  'create table if not exists public.organizations',
  'create table if not exists public.organization_members',
  'create table if not exists public.member_privileges',
  'create table if not exists public.app_records',
  'create table if not exists public.sync_changes',
  'enable row level security',
  'public.has_module_permission',
  'create policy app_records_read_by_module_privilege',
  'create policy app_records_insert_by_module_privilege',
  'create policy app_records_update_by_module_privilege',
  'create policy app_records_delete_by_module_privilege',
  'alter publication supabase_realtime add table public.app_records',
  'alter publication supabase_realtime add table public.sync_changes'
];

for (const token of required) {
  if (!migration.toLowerCase().includes(token.toLowerCase())) {
    throw new Error(`Missing required Supabase security/schema element: ${token}`);
  }
}

if (!atomicPrivileges.includes('security invoker') ||
    !atomicPrivileges.includes("('agenda','next_visit')") ||
    !atomicPrivileges.includes('private.has_module_permission') ||
    !atomicPrivileges.includes('grant execute on function public.save_member_module_privileges') ||
    !atomicPrivilegeTests.includes('non-administrators cannot assign module privileges') ||
    !atomicPrivilegeTests.includes('failed validation leaves the previously saved grants unchanged')) {
  throw new Error('Atomic privilege save migration or database tests are incomplete.');
}
if (/service_role\s*[:=]\s*['"][^'"]+['"]/i.test(readme)) {
  throw new Error('A service_role secret must never be committed.');
}
if (!readme.includes('localStorage') || !readme.includes('IndexedDB')) {
  throw new Error('README must document preservation of current local storage.');
}
const requiredWriteTests = [
  'authorized module',
  'without the module privilege',
  'can update a record',
  'cannot update a record',
  'can delete a record',
  'cannot delete a record',
  'cannot grant privileges to themselves',
  'cannot add members without organization administrator privilege'
];
if (!tests.includes('select plan(28);') || !tests.includes('has_table_privilege') ||
    !tests.includes('private.has_module_permission') ||
    !tests.includes('to_regprocedure') ||
    !triggerHardening.includes('revoke all on function public.capture_sync_change()') ||
    !triggerHardening.includes('revoke all on function public.create_profile_for_auth_user()') ||
    !privateHelper.includes('set schema private') ||
    requiredWriteTests.some((phrase) => !tests.toLowerCase().includes(phrase.toLowerCase()))) {
  throw new Error('Supabase database contract tests are incomplete.');
}

for (const token of [
  'createAgendaSyncAdapter',
  'pullModule',
  'pullChanges',
  'createRecord',
  'updateRecord',
  'removeRecord',
  'subscribeModule',
  "from('app_records')",
  "from('sync_changes')",
  "table:'sync_changes'",
  "filter:'organization_id=eq.'+orgId"
]) {
  if (!adapter.includes(token)) {
    throw new Error(`Supabase adapter is missing required isolated capability: ${token}`);
  }
}
if (!adapterTests.includes("createRecord performs INSERT only") ||
    !adapterTests.includes("updateRecord compares expected version and never upserts") ||
    !adapterTests.includes("database permission errors are returned to the caller")) {
  throw new Error('Adapter tests must prove insert-only creation, version-guarded updates, and RLS error propagation.');
}
if (/service_role/i.test(adapter)) {
  throw new Error('The browser adapter must never contain a service_role key.');
}

for (const token of [
  'createAgendaAuth',
  'signInWithPassword',
  'restoreSession',
  'requestPasswordReset',
  'onAuthStateChange',
  "signOut({ scope: 'local' })",
  "from('organization_members')"
]) {
  if (!auth.includes(token)) {
    throw new Error(`Authentication adapter is missing required isolated capability: ${token}`);
  }
}
if (/service_role/i.test(auth) || !authTests.includes("test('restores the current session")) {
  throw new Error('Authentication adapter security boundary or session tests are incomplete.');
}

console.log('Supabase foundation static checks passed.');
