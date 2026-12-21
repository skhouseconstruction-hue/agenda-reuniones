import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ALLOWED_ORIGINS = new Set([
  "https://agenda-reuniones-safl2.vercel.app",
  "https://skhouseconstruction-hue.github.io",
]);
function corsHeaders(origin: string) {
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) || local ? origin : "",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function reply(status: number, body: Record<string, unknown>, origin: string) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  const localOrigin = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (origin && !ALLOWED_ORIGINS.has(origin) && !localOrigin) {
    return new Response("Origin not allowed", { status: 403 });
  }
  if (req.method === "OPTIONS") return new Response("ok", { status: 200, headers: corsHeaders(origin) });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." }, origin);

  const authHeader = req.headers.get("authorization") ?? "";
  const token = authHeader.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return reply(401, { error: "Authentication required." }, origin);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("SUPABASE_SECRET_KEY");
  if (!supabaseUrl || !anonKey || !serviceKey) {
    return reply(500, { error: "Server configuration is incomplete." }, origin);
  }

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: authData, error: authError } = await authClient.auth.getUser(token);
  const caller = authData.user;
  if (authError || !caller) return reply(401, { error: "Session is invalid or expired." }, origin);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply(400, { error: "Invalid JSON body." }, origin); }
  const organizationId = String(body.organization_id ?? "");
  const email = String(body.email ?? "").trim().toLowerCase();
  const displayName = String(body.display_name ?? "").trim();
  const redirectTo = String(body.redirect_to ?? "");

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(organizationId)) {
    return reply(400, { error: "Invalid organization." }, origin);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return reply(400, { error: "Enter a valid email address." }, origin);
  }
  if ((caller.email ?? "").trim().toLowerCase() === email) {
    return reply(409, { error: "This is your own account. Enter the email address of the person you want to invite." }, origin);
  }
  if (!displayName || displayName.length > 120) {
    return reply(400, { error: "Enter a name of 1 to 120 characters." }, origin);
  }
  const allowedRedirect = "https://skhouseconstruction-hue.github.io/agenda-reuniones/acceso.html";
  if (redirectTo !== allowedRedirect) return reply(400, { error: "Invalid invitation redirect." }, origin);

  // Check the caller's grant with their own JWT so RLS applies exactly
  // as it does in the Users page. The service-role key is reserved for
  // privileged Auth administration after this authorization succeeds.
  const { data: callerGrant, error: grantError } = await authClient.from("member_privileges")
    .select("user_id")
    .eq("organization_id", organizationId)
    .eq("user_id", caller.id)
    .eq("module_key", "*")
    .eq("can_manage", true)
    .maybeSingle();
  if (grantError) return reply(500, { error: "Could not verify administrator privileges." }, origin);
  // Verify the inviter's active membership using the same authenticated
  // RLS context used by the Users screen. Do not use the service key for
  // this read; it can be rejected by PostgREST key/role configuration.
  const { data: callerMembership, error: membershipError } = await authClient.from("organization_members")
    .select("status")
    .eq("organization_id", organizationId)
    .eq("user_id", caller.id)
    .maybeSingle();
  if (membershipError) return reply(500, { error: "Could not verify organization membership." }, origin);
  if (!callerGrant || callerMembership?.status !== "active") {
    return reply(403, { error: "Only an active organization administrator can invite users." }, origin);
  }

  // Find an existing Auth account first so an already-linked member never
  // receives a duplicate invitation email.
  let invitedUser: { id: string; email?: string } | null = null;
  let page = 1;
  while (!invitedUser && page <= 20) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 500 });
    if (error) return reply(500, { error: "Could not verify whether this account already exists." }, origin);
    invitedUser = data.users.find((u) => (u.email ?? "").toLowerCase() === email) ?? null;
    if (data.users.length < 500) break;
    page += 1;
  }

  let createdNewAuthUser = false;
  if (invitedUser) {
    const { data: existingMembership, error: existingMembershipError } = await admin.from("organization_members")
      .select("user_id")
      .eq("organization_id", organizationId)
      .eq("user_id", invitedUser.id)
      .maybeSingle();
    if (existingMembershipError) return reply(500, { error: "Could not check existing membership." }, origin);
    if (existingMembership) return reply(409, { error: "This user is already a member of the organization." }, origin);
  } else {
    const inviteResult = await admin.auth.admin.inviteUserByEmail(email, {
      redirectTo,
      data: { display_name: displayName },
    });
    if (inviteResult.error || !inviteResult.data.user) {
      return reply(400, { error: inviteResult.error?.message ?? "Could not invite this email." }, origin);
    }
    invitedUser = inviteResult.data.user;
    createdNewAuthUser = true;
  }

  if (!invitedUser) return reply(500, { error: "Could not resolve the invited account." }, origin);

  const { data: profile, error: profileReadError } = await admin.from("profiles").select("display_name").eq("id", invitedUser.id).maybeSingle();
  if (profileReadError) {
    console.error("invite-member profile lookup failed", {
      code: profileReadError.code,
      message: profileReadError.message,
      details: profileReadError.details,
      hint: profileReadError.hint,
    });
    if (createdNewAuthUser) await admin.auth.admin.deleteUser(invitedUser.id);
    return reply(500, { error: "Could not verify the user profile. Check the profiles table permissions." }, origin);
  }
  if (!profile?.display_name?.trim()) {
    const { error: profileError } = await admin.from("profiles")
      .upsert({ id: invitedUser.id, display_name: displayName }, { onConflict: "id" });
    if (profileError) {
      if (createdNewAuthUser) await admin.auth.admin.deleteUser(invitedUser.id);
      return reply(500, { error: "The account was created but its profile could not be saved. Please retry." }, origin);
    }
  }

  const { error: insertError } = await admin.from("organization_members").insert({
    organization_id: organizationId,
    user_id: invitedUser.id,
    status: "active",
    created_by: caller.id,
  });
  if (insertError) {
    if (createdNewAuthUser) await admin.auth.admin.deleteUser(invitedUser.id);
    return reply(500, { error: "The invitation could not be linked to the organization. No new account was retained." }, origin);
  }

  return reply(200, {
    success: true,
    email,
    display_name: displayName,
    existing_account: !createdNewAuthUser,
    message: createdNewAuthUser
      ? "Invitation sent. The user must open the email and create a password."
      : "Existing account added to the organization. The user can sign in with their current password.",
  }, origin);
});
