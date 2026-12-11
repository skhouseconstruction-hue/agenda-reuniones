const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const MAX_BODY_BYTES = 64 * 1024;
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;
const MODULES = new Set(["meetings", "announcements", "volunteers", "shifts", "literature", "personal"]);

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
}
function fail(error, status = 400) { return json({ ok: false, error }, status); }
function allowedOrigin(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return null;
  const allowed = String(env.APP_ORIGINS || "").split(",").map(x => x.trim()).filter(Boolean);
  return allowed.includes(origin) ? origin : null;
}
function corsHeaders(request, env) {
  const origin = allowedOrigin(request, env);
  return origin ? { "access-control-allow-origin": origin, "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS", "access-control-allow-headers": "Content-Type,Authorization,X-Admin-Bootstrap-Token", "access-control-max-age": "86400", "vary": "Origin" } : {};
}
async function readJson(request) {
  const length = Number(request.headers.get("content-length") || 0);
  if (length > MAX_BODY_BYTES) throw new Error("El contenido supera el límite permitido.");
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) throw new Error("El contenido supera el límite permitido.");
  try { return JSON.parse(text); } catch { throw new Error("JSON inválido."); }
}
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}
async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}
async function passwordHash(password, saltHex) {
  const salt = saltHex ? Uint8Array.from(saltHex.match(/.{2}/g), x => parseInt(x, 16)) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 210000 }, key, 256);
  const hash = Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, "0")).join("");
  return { salt: Array.from(salt, b => b.toString(16).padStart(2, "0")).join(""), hash };
}
function validEmail(value) { return typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value); }
function validName(value) { return typeof value === "string" && value.trim().length >= 1 && value.trim().length <= 100; }
async function authenticate(request, env) {
  const match = /^Bearer\s+([a-f0-9]{64})$/i.exec(request.headers.get("Authorization") || "");
  if (!match) return null;
  const tokenHash = await sha256(match[1]);
  const row = await env.DB.prepare(
    "SELECT s.id AS session_id, s.user_id, s.organization_id, u.email, u.display_name, u.active, m.role FROM sessions s JOIN users u ON u.id=s.user_id JOIN memberships m ON m.user_id=u.id AND m.organization_id=s.organization_id WHERE s.token_hash=? AND s.expires_at > unixepoch() AND u.active=1"
  ).bind(tokenHash).first();
  return row || null;
}
function isAdmin(user) { return user && user.role === "admin"; }
function canWrite(user, moduleName) {
  if (!user) return false;
  if (user.role === "admin" || user.role === "editor") return true;
  return user.role === "volunteer" && ["volunteers", "shifts"].includes(moduleName);
}
async function createSession(env, user) {
  const token = randomToken();
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO sessions (id,user_id,organization_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,unixepoch()+?,unixepoch())")
    .bind(id, user.user_id, user.organization_id, await sha256(token), SESSION_TTL_SECONDS).run();
  return token;
}
async function route(request, env) {
  if (!env.DB) return fail("La base de datos D1 no está configurada.", 503);
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (request.method === "GET" && path === "/api/health") {
    return json({ ok: true, service: "agenda-reuniones-sync", databaseBindingConfigured: true, version: "0.1.0" });
  }
  if (request.method === "POST" && path === "/api/bootstrap-admin") {
    if (!env.ADMIN_BOOTSTRAP_TOKEN) return fail("El alta inicial está deshabilitada.", 403);
    const supplied = request.headers.get("X-Admin-Bootstrap-Token") || "";
    const expectedHash = await sha256(env.ADMIN_BOOTSTRAP_TOKEN);
    const suppliedHash = await sha256(supplied);
    if (expectedHash !== suppliedHash) return fail("Secreto administrativo incorrecto.", 401);
    const state = await env.DB.prepare("SELECT consumed FROM bootstrap_state WHERE id=1").first();
    if (!state || Number(state.consumed) !== 0) return fail("El administrador inicial ya fue creado o el alta no está preparada.", 409);
    const body = await readJson(request);
    const email = String(body.email || "").trim().toLowerCase();
    const displayName = String(body.display_name || "").trim();
    const password = body.password;
    if (!validEmail(email) || !validName(displayName) || typeof password !== "string" || password.length < 12 || password.length > 128) return fail("Datos inválidos. Verifica correo, nombre y contraseña de al menos 12 caracteres.");
    const { salt, hash } = await passwordHash(password);
    const userId = crypto.randomUUID();
    const orgId = crypto.randomUUID();
    const setupResults = await env.DB.batch([
      env.DB.prepare("UPDATE bootstrap_state SET consumed=1, consumed_at=unixepoch() WHERE id=1 AND consumed=0"),
      env.DB.prepare("INSERT INTO organizations (id,name,created_at) VALUES (?,?,unixepoch())").bind(orgId, "Organización principal"),
      env.DB.prepare("INSERT INTO users (id,email,display_name,password_salt,password_hash,active,created_at) VALUES (?,?,?,?,?,1,unixepoch())").bind(userId, email, displayName, salt, hash),
      env.DB.prepare("INSERT INTO memberships (organization_id,user_id,role,created_at) VALUES (?,?, 'admin',unixepoch())").bind(orgId, userId)
    ]);
    if (!setupResults?.[0]?.meta?.changes) return fail("El administrador inicial ya fue creado.", 409);
    return json({ ok: true, user: { email, display_name: displayName }, message: "Administrador inicial creado. Retira inmediatamente ADMIN_BOOTSTRAP_TOKEN y deshabilita el alta inicial." }, 201);
  }
  if (request.method === "POST" && path === "/api/login") {
    const body = await readJson(request);
    const email = String(body.email || "").trim().toLowerCase();
    const password = body.password;
    if (!validEmail(email) || typeof password !== "string" || password.length > 128) return fail("Credenciales inválidas.", 401);
    const user = await env.DB.prepare("SELECT u.id AS user_id,u.email,u.display_name,u.password_salt,u.password_hash,m.organization_id,m.role FROM users u JOIN memberships m ON m.user_id=u.id WHERE u.email=? AND u.active=1 LIMIT 1").bind(email).first();
    if (!user) return fail("Correo o contraseña incorrectos.", 401);
    const candidate = await passwordHash(password, user.password_salt);
    if (candidate.hash !== user.password_hash) return fail("Correo o contraseña incorrectos.", 401);
    const token = await createSession(env, user);
    return json({ ok: true, token, expiresIn: SESSION_TTL_SECONDS, user: { email: user.email, display_name: user.display_name, role: user.role } });
  }
  const user = await authenticate(request, env);
  if (request.method === "GET" && path === "/api/me") {
    if (!user) return fail("Sesión no válida o vencida.", 401);
    return json({ ok: true, user: { email: user.email, display_name: user.display_name, roles: [user.role], organizationId: user.organization_id } });
  }
  if (request.method === "POST" && path === "/api/logout") {
    if (!user) return fail("Sesión no válida o vencida.", 401);
    const token = /^Bearer\s+([a-f0-9]{64})$/i.exec(request.headers.get("Authorization") || "")?.[1];
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await sha256(token)).run();
    return json({ ok: true });
  }
  if (path === "/api/sync" && request.method === "GET") {
    if (!user) return fail("Inicia sesión para continuar.", 401);
    const moduleName = url.searchParams.get("module") || "";
    if (!MODULES.has(moduleName)) return fail("Módulo no válido.");
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 100), 1), 250);
    const cursor = Math.max(Number(url.searchParams.get("since") || 0), 0);
    if (!Number.isSafeInteger(cursor)) return fail("Cursor inválido.");
    const rows = await env.DB.prepare("SELECT s.record_id,s.payload,s.version,s.updated_at,s.deleted,MAX(c.id) AS cursor_id FROM change_log c JOIN sync_records s ON s.organization_id=c.organization_id AND s.module=c.module AND s.record_id=c.record_id WHERE c.organization_id=? AND c.module=? AND c.id>? GROUP BY s.record_id,s.payload,s.version,s.updated_at,s.deleted ORDER BY cursor_id LIMIT ?").bind(user.organization_id, moduleName, cursor, limit).all();
    const nextCursor = rows.results?.length ? Math.max(cursor, ...rows.results.map(row => row.cursor_id)) : cursor;
    return json({ ok: true, module: moduleName, records: (rows.results || []).map(row => ({ id: row.record_id, data: JSON.parse(row.payload), version: row.version, updatedAt: row.updated_at, deleted: Boolean(row.deleted) })), nextCursor });
  }
  const syncMatch = /^\/api\/sync\/([a-z-]+)\/([A-Za-z0-9_-]{1,100})$/.exec(path);
  if (syncMatch && ["PUT", "DELETE"].includes(request.method)) {
    if (!user) return fail("Inicia sesión para continuar.", 401);
    const [, moduleName, recordId] = syncMatch;
    if (!MODULES.has(moduleName)) return fail("Módulo no válido.");
    if (!canWrite(user, moduleName)) return fail("No tienes permiso para modificar este módulo.", 403);
    const existing = await env.DB.prepare("SELECT version FROM sync_records WHERE organization_id=? AND module=? AND record_id=?").bind(user.organization_id, moduleName, recordId).first();
    const body = request.method === "PUT" ? await readJson(request) : {};
    const expectedVersion = Number(request.headers.get("If-Match") || body.expectedVersion || 0);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) return fail("Versión esperada inválida.");
    if ((existing?.version || 0) !== expectedVersion) return json({ ok: false, error: "Conflicto de versión. Actualiza el registro antes de volver a guardar.", currentVersion: existing?.version || 0 }, 409);
    const nextVersion = expectedVersion + 1;
    const deleted = request.method === "DELETE" ? 1 : 0;
    const payload = deleted ? "{}" : JSON.stringify(body.data);
    if (!deleted && (body.data === undefined || payload.length > MAX_BODY_BYTES)) return fail("Falta el contenido del registro o supera el límite.");
    const now = Math.floor(Date.now() / 1000);
    const writeResults = await env.DB.batch([
      env.DB.prepare("INSERT INTO sync_records (organization_id,module,record_id,payload,version,updated_at,deleted,updated_by) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(organization_id,module,record_id) DO UPDATE SET payload=excluded.payload,version=excluded.version,updated_at=excluded.updated_at,deleted=excluded.deleted,updated_by=excluded.updated_by WHERE sync_records.version=?")
        .bind(user.organization_id, moduleName, recordId, payload, nextVersion, now, deleted, user.user_id, expectedVersion),
      env.DB.prepare("INSERT INTO change_log (organization_id,module,record_id,version,changed_at,changed_by,operation) SELECT ?,?,?,?,?,?,? WHERE changes() > 0")
        .bind(user.organization_id, moduleName, recordId, nextVersion, now, user.user_id, deleted ? "delete" : "upsert")
    ]);
    if (!writeResults?.[0]?.meta?.changes) return json({ ok: false, error: "Conflicto de versión. Actualiza el registro antes de volver a guardar." }, 409);
    return json({ ok: true, id: recordId, version: nextVersion, updatedAt: now });
  }
  return fail("Ruta no encontrada.", 404);
}

export default {
  async fetch(request, env) {
    const headers = corsHeaders(request, env);
    if (request.method === "OPTIONS") {
      if (request.headers.get("Origin") && !allowedOrigin(request, env)) return fail("Origen no autorizado.", 403);
      return new Response(null, { status: 204, headers });
    }
    if (request.headers.get("Origin") && !allowedOrigin(request, env)) return fail("Origen no autorizado.", 403);
    try {
      const response = await route(request, env);
      const merged = new Headers(response.headers);
      for (const [key, value] of Object.entries(headers)) merged.set(key, value);
      return new Response(response.body, { status: response.status, headers: merged });
    } catch (error) {
      const response = fail(error instanceof Error ? error.message : "Error interno.", 500);\n      const merged = new Headers(response.headers);\n      for (const [key, value] of Object.entries(headers)) merged.set(key, value);\n      return new Response(response.body, { status: response.status, headers: merged });
    }
  }
};
