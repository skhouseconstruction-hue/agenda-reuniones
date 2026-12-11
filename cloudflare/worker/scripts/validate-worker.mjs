import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

const workerPath = "cloudflare/worker/src/index.js";
const schemaPath = "cloudflare/worker/migrations/0001_initial.sql";
const configPath = "cloudflare/worker/wrangler.toml";
const worker = readFileSync(workerPath, "utf8");
const schema = readFileSync(schemaPath, "utf8");
const config = readFileSync(configPath, "utf8");

const syntax = spawnSync(process.execPath, ["--check", workerPath], { encoding: "utf8" });
assert.equal(syntax.status, 0, syntax.stderr || "Sintaxis del Worker inválida.");

for (const route of ["/api/health", "/api/bootstrap-admin", "/api/login", "/api/me", "/api/logout", "/api/sync"]) {
  assert.ok(worker.includes(route), `Falta ruta requerida: ${route}`);
}
for (const table of ["organizations", "users", "memberships", "sessions", "sync_records", "change_log"]) {
  assert.ok(schema.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `Falta tabla D1: ${table}`);
}
assert.ok(worker.includes("PBKDF2") && worker.includes("210000"), "La contraseña debe derivarse con PBKDF2.");
assert.ok(worker.includes("If-Match") && worker.includes("409"), "Debe existir control de concurrencia.");
assert.ok(worker.includes("APP_ORIGINS"), "Debe existir lista de orígenes permitidos.");
assert.ok(config.includes("REEMPLAZAR_CON_ID_REAL_DE_D1"), "La configuración debe exigir el ID real de D1.");
console.log("Validación estática del backend Cloudflare: correcta.");
