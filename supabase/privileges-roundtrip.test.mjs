import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('./users.mjs', import.meta.url), 'utf8');
function readFrozenArray(name) {
  const match = source.match(new RegExp('const ' + name + ' = Object\\.freeze\\(([\\s\\S]*?)\\);'));
  assert.ok(match, 'No se encontró el catálogo ' + name + ' en users.mjs');
  return vm.runInNewContext('(' + match[1] + ')');
}

const modules = readFrozenArray('MODULES');
const actions = readFrozenArray('ACTIONS');
const actionKeys = Array.from(actions, (item) => item.key);
const organizationId = 'org-test-isolated';
const userId = 'user-test-isolated';

function createMockPrivilegesTable() {
  const rows = new Map();
  const keyOf = (row) => [row.organization_id, row.user_id, row.module_key].join(':');
  return {
    async upsert(row) {
      rows.set(keyOf(row), structuredClone(row));
      return { error: null };
    },
    async remove(org, user, module) {
      rows.delete([org, user, module].join(':'));
      return { error: null };
    },
    async select(org, user) {
      return [...rows.values()]
        .filter((row) => row.organization_id === org && row.user_id === user)
        .map((row) => structuredClone(row));
    }
  };
}

async function persistForm(table, selections) {
  for (const module of modules) {
    const values = Object.fromEntries(actionKeys.map((key) => [key, Boolean(selections[module.key]?.[key])]));
    if (Object.values(values).some(Boolean)) {
      const result = await table.upsert({
        organization_id: organizationId,
        user_id: userId,
        module_key: module.key,
        ...values
      });
      assert.equal(result.error, null);
    } else {
      const result = await table.remove(organizationId, userId, module.key);
      assert.equal(result.error, null);
    }
  }
}

test('catálogo de módulos y acciones coincide con el formulario de Privilegios', () => {
  assert.equal(modules.length, 14);
  assert.equal(new Set(modules.map((item) => item.key)).size, modules.length, 'Hay claves de módulo duplicadas');
  assert.deepEqual(actionKeys, ['can_view', 'can_create', 'can_update', 'can_delete']);
  assert.ok(source.includes(".select('user_id,module_key,can_view,can_create,can_update,can_delete')"));
  assert.ok(source.includes("onConflict: 'organization_id,user_id,module_key'"));
});

test('guarda, vuelve a consultar y recupera los cuatro permisos en los 14 módulos', async () => {
  const table = createMockPrivilegesTable();
  const selections = Object.fromEntries(modules.map((module, index) => [
    module.key,
    Object.fromEntries(actionKeys.map((key, actionIndex) => [key, (index + actionIndex) % 2 === 0]))
  ]));

  await persistForm(table, selections);
  const recovered = await table.select(organizationId, userId);
  const byModule = new Map(recovered.map((row) => [row.module_key, row]));

  for (const module of modules) {
    const expected = selections[module.key];
    const actual = byModule.get(module.key);
    if (Object.values(expected).some(Boolean)) {
      assert.ok(actual, 'No se recuperó el módulo ' + module.key);
      for (const key of actionKeys) assert.equal(actual[key], expected[key], module.key + ' / ' + key);
    } else {
      assert.equal(actual, undefined);
    }
  }
  assert.equal(recovered.length, modules.filter((module) => Object.values(selections[module.key]).some(Boolean)).length);
});

test('actualiza permisos y elimina del almacenamiento los módulos sin casillas activas', async () => {
  const table = createMockPrivilegesTable();
  const initial = Object.fromEntries(modules.map((module) => [
    module.key,
    { can_view: true, can_create: true, can_update: false, can_delete: false }
  ]));
  await persistForm(table, initial);

  const changed = Object.fromEntries(modules.map((module, index) => [
    module.key,
    index === 0
      ? { can_view: false, can_create: false, can_update: true, can_delete: true }
      : { can_view: false, can_create: false, can_update: false, can_delete: false }
  ]));
  await persistForm(table, changed);

  const recovered = await table.select(organizationId, userId);
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].module_key, modules[0].key);
  assert.equal(recovered[0].can_view, false);
  assert.equal(recovered[0].can_create, false);
  assert.equal(recovered[0].can_update, true);
  assert.equal(recovered[0].can_delete, true);
});
