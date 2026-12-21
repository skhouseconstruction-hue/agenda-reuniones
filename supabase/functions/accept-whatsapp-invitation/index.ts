import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const ALLOWED = new Set(["https://agenda-reuniones-git-feat-invitaciones-seguras-whatsapp-safl2.vercel.app","https://skhouseconstruction-hue.github.io"]);
const allowedOrigin = (origin:string) => ALLOWED.has(origin) || /^https:\/\/agenda-reuniones-[a-z0-9-]+-safl2\.vercel\.app$/.test(origin);
const headers=(origin:string)=>({"Access-Control-Allow-Origin":allowedOrigin(origin)?origin:"","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin"});
const reply=(status:number,data:Record<string,unknown>,origin:string)=>new Response(JSON.stringify(data),{status,headers:{...headers(origin),"Content-Type":"application/json"}});
const sha256=async(value:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)))).map(x=>x.toString(16).padStart(2,"0")).join("");
Deno.serve(async(req)=>{
 const origin=req.headers.get("origin")??"";
 if(origin&&!allowedOrigin(origin)) return new Response("Origin not allowed",{status:403});
 if(req.method==="OPTIONS") return new Response("ok",{headers:headers(origin)});
 if(req.method!=="POST") return reply(405,{error:"Method not allowed."},origin);
 let body;try{body=await req.json()}catch{return reply(400,{error:"Invalid JSON."},origin)}
 const token=String(body.token??""),password=String(body.password??"");
 if(!/^[a-f0-9]{64}$/i.test(token)||password.length<10||password.length>128) return reply(400,{error:"Enlace inválido o contraseña fuera del rango permitido (10 a 128 caracteres)."},origin);
 const url=Deno.env.get("SUPABASE_URL")!,key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??Deno.env.get("SUPABASE_SECRET_KEY");
 if(!url||!key)return reply(500,{error:"Server configuration incomplete."},origin);
 const admin=createClient(url,key,{auth:{persistSession:false}});
 const {data:invite,error:lookupError}=await admin.from("member_invitations").select("email,display_name,expires_at,used_at").eq("token_hash",await sha256(token)).maybeSingle();
 if(lookupError)return reply(500,{error:"No se pudo verificar la invitación."},origin);
 if(!invite||invite.used_at||new Date(invite.expires_at).getTime()<=Date.now())return reply(410,{error:"La invitación venció, ya fue utilizada o no es válida. Solicita una nueva al administrador."},origin);
 const {data:created,error:createError}=await admin.auth.admin.createUser({email:invite.email,password,email_confirm:true,user_metadata:{display_name:invite.display_name}});
 if(createError||!created.user)return reply(409,{error:createError?.message??"No se pudo crear la cuenta."},origin);
 const {data:accepted,error:acceptError}=await admin.rpc("accept_member_invitation",{p_token_hash:await sha256(token),p_user_id:created.user.id});
 if(acceptError||!accepted?.length){
  await admin.auth.admin.deleteUser(created.user.id);
  console.error("accept invitation failed",acceptError);
  return reply(409,{error:"No se pudo completar la aceptación. El enlace puede haber sido usado por otra persona."},origin);
 }
 return reply(200,{success:true,email:invite.email,message:"Cuenta creada y acceso activado. Ya puedes iniciar sesión."},origin);
});
