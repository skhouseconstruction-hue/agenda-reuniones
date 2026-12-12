import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://skhouseconstruction-hue.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  if (origin && origin !== "https://skhouseconstruction-hue.github.io" &&
      !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    return new Response("Origin not allowed", { status: 403 });
  }
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." });

  const authHeader = req.headers.get("authorization") ?? "";
  const token = authHeader.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return reply(401, { error: "Authentication required." });

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("SUPABASE_SECRET_KEY");
  if (!supabaseUrl || !anonKey || !serviceKey) {
    return reply(500, { error: "Server configuration is incomplete." });
  }

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: authData, error: authError } = await authClient.auth.getUser(token);
  const caller = authData.user;
  if (authError || !caller) return reply(401, { error: "Session is invalid or expired." });

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply(400, { error: "Invalid JSON body." }); }
  const organizationId = String(body.organization_id ?? "");
  const email = String(body.email ?? "").trim().toLowerCase();
  const displayName = String(body.display_name ?? "").trim();
  const redirectTo = String(body.redirect_to ?? "");

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(organizationId)) {
    return reply(400, { error: "Invalid organization." });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return reply(400, { error: "Enter a valid email address." });
  }
  if (!displayName || displayName.length > 120) {
    return reply(400, { error: "Enter a name of 1 to 120 characters." });
  }
  const allowedRedirect = "https://skhouseconstruction-hue.github.io/agenda-reuniones/acceso.html";
  if (redirectTo !== allowedRedirect) return reply(400, { error: "Invalid invitation redirect." });

  const { data: callerGrant, error: grantError } = await admin.from("member_privileges")
    .select("user_id")
    .eq("organization_id", organizationId)
    .eq("user_id", caller.id)
    .eq("module_key", "*")
    .eq("can_manage", true)
    .maybeSingle();
  if (grantError) return reply(500, { error: "Could not verify administrator privileges." });
  const { data: callerMembership, error: membershipError } = await admin.from("organization_members")
    .select("status")
    .eq("organization_id", organizationId)
    .eq("user_id", caller.id)
    .maybeSingle();
  if (membershipError) return reply(500, { error: "Could not verify organization membership." });
  if (!callerGrant || callerMembership?.status !== "active") {
    return reply(403, { error: "Only an active organization administrator can invite users." });
  }

  // Find an existing Auth account first so an already-linked member never
  // receives a duplicate invitation email.
  let invitedUser: { id: string; email?: string } | null = null;
  let page = 1;
  while (!invitedUser && page <= 20) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 500 });
    if (error) return reply(500, { error: "Could not verify whether this account already exists." });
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
    if (existingMembershipError) return reply(500, { error: "Could not check existing membership." });
    if (existingMembership) return reply(409, { error: "This user is already a member of the organization." });
  } else {
    const inviteResult = await admin.auth.admin.inviteUserByEmail(email, {
      redirectTo,
      data: { display_name: displayName },
    });
    if (inviteResult.error || !inviteResult.data.user) {
      return reply(400, { error: inviteResult.error?.message ?? "Could not invite this email." });
    }
    invitedUser = inviteResult.data.user;
    createdNewAuthUser = true;
  }

  if (!invitedUser) return reply(500, { error: "Could not resolve the invited account." });\n\n  const { data: profile, error: profileReadError } = await admin.from("profiles").select("display_name").eq("id", invitedUser.id).maybeSingle();\n  if (profileReadError) { if (createdNewAuthUser) await admin.auth.admin.deleteUser(invitedUser.id); return reply(500, { error: "Could not verify the user profile." }); }
  if (!profile?.display_name?.trim()) {
    const { error: profileError } = await admin.from("profiles")
      .upsert({ id: invitedUser.id, display_name: displayName }, { onConflict: "id" });
    if (profileError) {
      if (createdNewAuthUser) await admin.auth.admin.deleteUser(invitedUser.id);
      return reply(500, { error: "The account was created but its profile could not be saved. Please retry." });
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
    return reply(500, { error: "The invitation could not be linked to the organization. No new account was retained." });
  }

  return reply(200, {
    success: true,
    email,
    display_name: displayName,
    existing_account: !createdNewAuthUser,
    message: createdNewAuthUser
      ? "Invitation sent. The user must open the email and create a password."
      : "Existing account added to the organization. The user can sign in with their current password.",
  });
});
