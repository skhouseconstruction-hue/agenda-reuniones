import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './public-config.mjs';
const $=id=>document.getElementById(id);
const token=new URLSearchParams(location.search).get('token')||'';
const form=$('acceptForm'),button=$('acceptButton'),status=$('status');
function show(message,kind=''){status.textContent=message;status.className='status'+(kind?' '+kind:'');}
if(!/^[a-f0-9]{64}$/i.test(token)){form.hidden=true;show('El enlace de invitación no es válido. Solicita uno nuevo al administrador.','error');}
form.addEventListener('submit',async event=>{
 event.preventDefault();
 const password=$('password').value;
 if(password.length<10||password!==$('confirm').value){show(password!==$('confirm').value?'Las contraseñas no coinciden.':'La contraseña debe tener al menos 10 caracteres.','error');return;}
 button.disabled=true;show('Verificando invitación y creando tu cuenta…');
 try{
  const response=await fetch(SUPABASE_URL+'/functions/v1/accept-whatsapp-invitation',{
   method:'POST',headers:{'apikey':SUPABASE_PUBLISHABLE_KEY,'Content-Type':'application/json'},
   body:JSON.stringify({token,password})
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(result.error||'No se pudo aceptar la invitación.');
  form.hidden=true;$('loginLink').hidden=false;
  show('Cuenta creada y acceso activado para '+result.email+'. Ya puedes iniciar sesión con tu correo y la contraseña que acabas de crear.','ok');
  history.replaceState({},document.title,location.pathname);
 }catch(error){show(String(error?.message||'No se pudo aceptar la invitación.'),'error');}
 finally{button.disabled=false;}
});