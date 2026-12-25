import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgendaSyncAdapter } from './adapter.js';
function makeClient({rows=[{id:'record-1',version:2}]}={}) {
 const calls=[];
 const client={from(table){return {
  insert(payload){calls.push({method:'insert',table,payload});return this;},
  update(payload){calls.push({method:'update',table,payload});return this;},
  delete(){calls.push({method:'delete',table});return this;},
  not(column,operator,value){calls.push({method:'not',table,column,operator,value});return this;},
  order(column,options){calls.push({method:'order',table,column,options});return this;},
  limit(value){calls.push({method:'limit',table,value});return this;},
  is(column,value){calls.push({method:'is',table,column,value});return this;},
  select(columns){calls.push({method:'select',table,columns});return this;},
  eq(column,value){calls.push({method:'eq',table,column,value});return this;},
  single(){return Promise.resolve({data:rows[0]||null,error:null});},
  then(resolve){resolve({data:rows,error:null});}
 };},channel(){throw new Error('not used');}};
 return {client,calls};
}
test('createRecord performs INSERT only and preserves organization scope',async()=>{
 const {client,calls}=makeClient(), a=createAgendaSyncAdapter({client,organizationId:' org-1 '});
 await a.createRecord('agenda','event-1',{title:'Meeting'});
 assert.ok(calls.some(c=>c.method==='insert')); assert.ok(!calls.some(c=>c.method==='update'||c.method==='delete'));
 assert.deepEqual(calls.find(c=>c.method==='insert').payload,{organization_id:'org-1',module_key:'agenda',record_key:'event-1',data:{title:'Meeting'}});
});
test('updateRecord compares expected version and never upserts',async()=>{
 const {client,calls}=makeClient(), a=createAgendaSyncAdapter({client,organizationId:'org-1'});
 const result=await a.updateRecord('agenda','event-1',{title:'Updated'},4);
 assert.equal(result.version,2); assert.ok(calls.some(c=>c.method==='update')); assert.ok(!calls.some(c=>c.method==='insert'));
 assert.deepEqual(calls.filter(c=>c.method==='eq').map(({column,value})=>[column,value]),[['organization_id','org-1'],['module_key','agenda'],['record_key','event-1'],['version',4]]);
});
test('stale update returns null rather than overwriting',async()=>{
 const {client}=makeClient({rows:[]}), a=createAgendaSyncAdapter({client,organizationId:'org-1'});
 assert.equal(await a.updateRecord('agenda','event-1',{title:'stale'},1),null);
});
test('removeRecord writes a version-guarded tombstone instead of a physical delete',async()=>{
 const {client,calls}=makeClient({rows:[{id:'record-1',organization_id:'org-1',module_key:'agenda',record_key:'event-1',version:3,updated_at:'2026-12-14T00:00:00Z',deleted_at:'2026-12-14T00:00:00Z'}]}), a=createAgendaSyncAdapter({client,organizationId:'org-1'});
 const result=await a.removeRecord('agenda','event-1',2);
 assert.equal(result.version,3);
 assert.ok(calls.some(c=>c.method==='update'&&c.payload.deleted_at));
 assert.ok(calls.some(c=>c.method==='eq'&&c.column==='version'&&c.value===2));
 assert.ok(calls.some(c=>c.method==='is'&&c.column==='deleted_at'&&c.value===null));
 assert.ok(!calls.some(c=>c.method==='delete'));
 await assert.rejects(a.removeRecord('agenda','event-1',0),RangeError);
});
test('write methods reject invalid payloads and missing expected versions',async()=>{
 const {client,calls}=makeClient(), a=createAgendaSyncAdapter({client,organizationId:'org-1'});
 await assert.rejects(a.createRecord('agenda','event-1',[]),TypeError);
 await assert.rejects(a.updateRecord('agenda','event-1',{},undefined),RangeError);
 assert.equal(calls.length,0);
});
test('database permission errors are returned to the caller',async()=>{
 const error={code:'42501',message:'row-level security policy violation'};
 const client={from(){return {insert(){return this;},select(){return this;},single(){return Promise.resolve({data:null,error});}};},channel(){}};
 const a=createAgendaSyncAdapter({client,organizationId:'org-1'});
 await assert.rejects(a.createRecord('agenda','event-1',{}),e=>e===error);
});

test('pullModule rejects an over-limit result instead of silently truncating it', async () => {
 const {client}=makeClient();
 const originalFrom=client.from.bind(client);
 client.from=(table)=>{
  const query=originalFrom(table);
  query.order=()=>query;
  query.limit=()=>query;
  query.gt=()=>query;
  query.then=(resolve)=>resolve({data:[],error:null,count:1001});
  return query;
 };
 const adapter=createAgendaSyncAdapter({client,organizationId:'org-1'});
 await assert.rejects(adapter.pullModule('agenda',{limit:1000}),RangeError);
});

test('pullTombstones rejects a truncated deletion snapshot', async () => {
 const {client}=makeClient();
 const originalFrom=client.from.bind(client);
 client.from=(table)=>{
  const query=originalFrom(table);
  query.order=()=>query;
  query.limit=()=>query;
  query.then=(resolve)=>resolve({data:[],error:null,count:1001});
  return query;
 };
 const adapter=createAgendaSyncAdapter({client,organizationId:'org-1'});
 await assert.rejects(adapter.pullTombstones('agenda',{limit:1000}),RangeError);
});
