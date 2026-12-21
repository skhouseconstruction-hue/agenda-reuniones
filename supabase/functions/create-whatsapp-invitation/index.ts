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
 const token=req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
 if(!token) return reply(401,{error:"Authentication required."},origin);
 const url=Deno.env.get("SUPABASE_URL")!, anon=Deno.env.get("SUPABASE_ANON_KEY")!, key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??Deno.env.get("SUPABASE_SECRET_KEY");
 if(!url||!anon||!key) return reply(500,{error:"Server configuration incomplete."},origin);
 const auth=createClient(url,anon,{auth:{persistSession:false},global:{headers:{Authorization:`Bearer ${token}`}}});
 const admin=createClient(url,key,{auth:{persistSession:false}});
 const {data:{user},error:userError}=await auth.auth.getUser(token);
 if(userError||!user) return reply(401,{error:"Session invalid or expired."},origin);
 let body; try{body=await req.json()}catch{return reply(400,{error:"Invalid JSON."},origin)}
 const org=String(body.organization_id??""),email=String(body.email??"").trim().toLowerCase(),name=String(body.display_name??"").trim();
 if(!/^[0-9a-f-]{36}$/i.test(org)||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254||!name||name.length>120) return reply(400,{error:"Revisa organización, nombre y correo."},origin);
 if((user.email??"").toLowerCase()===email) return reply(409,{error:"No puedes invitar tu propia cuenta."},origin);
 const [{data:grant,error:ge},{data:membership,error:me}] = await Promise.all([
  auth.from("member_privileges").select("user_id").eq("organization_id",org).eq("user_id",user.id).eq("module_key","*").eq("can_manage",true).maybeSingle(),
  auth.from("organization_members").select("status").eq("organization_id",org).eq("user_id",user.id).maybeSingle()
 ]);
 if(ge||me) return reply(500,{error:"No se pudieron verificar tus privilegios y membresía."},origin);
 if(!grant||membership?.status!=="active") return reply(403,{error:"Solo un administrador activo puede invitar."},origin);
 const {data:members,error:memberError}=await admin.from("organization_members").select("user_id").eq("organization_id",org);
 if(memberError) return reply(500,{error:"No se pudo comprobar la lista de miembros."},origin);
 if(members?.some(x=>x.user_id===user.id)){} 
 const {data:authUsers,error:listError}=await admin.auth.admin.listUsers({page:1,perPage:1000});
 if(listError) return reply(500,{error:"No se pudo comprobar la cuenta invitada."},origin);
 const existing=authUsers.users.find(x=>(x.email??"").toLowerCase()===email);
 if(existing){
  if((members??[]).some(x=>x.user_id===existing.id)) return reply(409,{error:"Esta persona ya pertenece a la organización."},origin);
  return reply(409,{error:"Ese correo ya tiene una cuenta. La persona debe iniciar sesión para que el administrador pueda vincularla."},origin);
 }
 // A resend invalidates earlier pending links for this same email and organization.
 const {error:revokeError}=await admin.from("member_invitations").delete()
  .eq("organization_id",org).eq("email",email).is("used_at",null);
 if(revokeError) return reply(500,{error:"No se pudieron renovar las invitaciones pendientes."},origin);
 const random=new Uint8Array(32); crypto.getRandomValues(random);
 const raw=Array.from(random).map(x=>x.toString(16).padStart(2,"0")).join("");
 const hash=await sha256(raw);
 const {error:insertError}=await admin.from("member_invitations").insert({organization_id:org,email,display_name:name,token_hash:hash,created_by:user.id,expires_at:new Date(Date.now()+48*60*60*1000).toISOString()});
 if(insertError) return reply(500,{error:"No se pudo crear la invitación segura."},origin);
 const base="https://agenda-reuniones-git-feat-invitaciones-seguras-whatsapp-safl2.vercel.app";
 const invitation_url=base+"/invitacion.html?token="+raw;
 return reply(200,{success:true,email,display_name:name,invitation_url,expires_in_hours:48,message:"Invitación creada. Compártela por WhatsApp; vence en 48 horas y solo se puede usar una vez."},origin);
});
