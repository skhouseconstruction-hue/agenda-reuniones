import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const start=html.indexOf("const KEY='mi_agenda_reuniones_v1';");
const end=html.indexOf('const icons={',start);
assert.notEqual(start,-1,'No se encontraron las claves de almacenamiento');
assert.notEqual(end,-1,'No se encontró el final de la inicialización');
const initSource=html.slice(start,end);

function storage(seed={}){
 const values=new Map(Object.entries(seed));
 return {
  values,
  getItem(k){return values.has(k)?values.get(k):null},
  setItem(k,v){values.set(k,String(v))},
  removeItem(k){values.delete(k)}
 };
}
function boot(localStorage){
 const context={localStorage,console:{warn(){},error(){}}};
 vm.runInNewContext(initSource+'\nthis.serviceRecords=serviceRecords;this.studyRecords=studyRecords;this.serviceProfile=serviceProfile;',context);
 return context;
}

test('inicializa y respalda registros de servicio sin sobrescribir una copia existente',()=>{
 const current=JSON.stringify([{id:'servicio-actual'}]);
 const oldBackup=JSON.stringify([{id:'respaldo-previo'}]);
 const ls=storage({mi_agenda_servicio_v1:current,mi_agenda_servicio_backup_v1:oldBackup});
 const app=boot(ls);
 assert.equal(app.serviceRecords[0].id,'servicio-actual');
 assert.equal(ls.getItem('mi_agenda_servicio_backup_v1'),oldBackup);
});
test('recupera registros de servicio cuando falta el almacenamiento principal',()=>{
 const backup=JSON.stringify([{id:'servicio-recuperado'}]);
 const ls=storage({mi_agenda_servicio_backup_v1:backup});
 const app=boot(ls);
 assert.equal(app.serviceRecords[0].id,'servicio-recuperado');
 assert.equal(ls.getItem('mi_agenda_servicio_v1'),backup);
});
test('inicializa y recupera registros de estudios desde su respaldo',()=>{
 const backup=JSON.stringify([{id:'estudio-recuperado'}]);
 const ls=storage({mi_agenda_estudios_backup_v1:backup});
 const app=boot(ls);
 assert.equal(app.studyRecords[0].id,'estudio-recuperado');
 assert.equal(ls.getItem('mi_agenda_estudios_v1'),backup);
});
test('crea respaldo inicial de la agenda principal cuando todavía no existe',()=>{
 const current=JSON.stringify([{id:'agenda-principal'}]);
 const ls=storage({mi_agenda_reuniones_v1:current});
 boot(ls);
 assert.equal(ls.getItem('mi_agenda_reuniones_backup_v1'),current);
});
test('restaura la agenda principal desde el respaldo cuando falta el registro',()=>{
 const backup=JSON.stringify([{id:'agenda-restaurada'}]);
 const ls=storage({mi_agenda_reuniones_backup_v1:backup});
 boot(ls);
 assert.equal(ls.getItem('mi_agenda_reuniones_v1'),backup);
});
