/** State + context tests against the real lib/db.ts, pointed at a scratch database (deleted afterwards). */
const {test, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname,'..');
const scratch = path.join(root,'.security-test','state-db-'+process.pid);
fs.rmSync(scratch,{recursive:true,force:true});
process.env.ROOM_DATA_DIR = scratch;
const sandboxGlobals = {process,Buffer,Response,Request,URL,AbortSignal,AbortController,console,setTimeout,clearTimeout,atob};
function load(file, stubs = {}) {
  const module = {exports:{}};
  const source = ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}
  }).outputText;
  vm.runInNewContext(source,{module,exports:module.exports,require:n=> n in stubs ? stubs[n] : require(n),...sandboxGlobals},{filename:file});
  return module.exports;
}
const db = load('lib/db.ts');
const members = load('lib/members.ts');
const context = load('lib/context.ts',{'./db':db,'./members':members,'./media':{fileParts:()=>[]},
  './tools/config':{SHARED:'Shared',listRoots:()=>[],memberFolder:()=>''}});
const system = (pid) => context.buildRequest(pid,'claude',[],new AbortController().signal).system;

test('archived decision leaves the AI context, stays in state, and comes back on restore',()=>{
  const p = db.createProject('Archive test scratch');
  db.createDecision(p.id,'Keep the blue palette');
  db.createDecision(p.id,'Ship on Friday');
  const d = db.getState(p.id).decisions.find(x=>x.text==='Ship on Friday');
  assert.equal(d.archived,false);
  assert.match(system(p.id),/Ship on Friday/);
  db.setDecisionArchived(d.id,true);
  assert.equal(db.getState(p.id).decisions.find(x=>x.id===d.id).archived,true);
  assert.doesNotMatch(system(p.id),/Ship on Friday/);
  assert.match(system(p.id),/Keep the blue palette/);
  db.setDecisionArchived(d.id,false);
  assert.equal(db.getState(p.id).decisions.find(x=>x.id===d.id).archived,false);
  assert.match(system(p.id),/Ship on Friday/);
});
test('all decisions archived removes the Decisions layer entirely',()=>{
  const p = db.createProject('Archive empty scratch');
  db.createDecision(p.id,'Only one');
  db.setDecisionArchived(db.getState(p.id).decisions[0].id,true);
  assert.doesNotMatch(system(p.id),/# Approved Decisions/);
});
test('decision PATCH is partial and rejects an empty body',async()=>{
  const p = db.createProject('Patch scratch');
  db.createDecision(p.id,'Original');
  const id = db.getState(p.id).decisions[0].id;
  const api = load('app/api/decisions/[id]/route.ts',{'@/lib/db':db,'@/lib/http':load('lib/http.ts')});
  const call = (body) => api.PATCH(new Request('http://x',{method:'PATCH',body:JSON.stringify(body)}),{params:Promise.resolve({id})});
  assert.equal((await call({archived:true})).status,200);
  let d = db.getState(p.id).decisions[0]; assert.equal(d.archived,true); assert.equal(d.text,'Original');
  assert.equal((await call({text:'Edited'})).status,200);
  d = db.getState(p.id).decisions[0]; assert.equal(d.archived,true); assert.equal(d.text,'Edited');
  assert.equal((await call({})).status,400);
  assert.equal((await call({archived:'yes'})).status,400);
});
test('task API validates owner and status, patches partially, and getState includes tasks',async()=>{
  const p = db.createProject('Task API scratch');
  const http = load('lib/http.ts'), types = load('lib/types.ts');
  const create = load('app/api/projects/[id]/tasks/route.ts',{'@/lib/db':db,'@/lib/http':http,'@/lib/types':types});
  const one = load('app/api/tasks/[id]/route.ts',{'@/lib/db':db,'@/lib/http':http,'@/lib/types':types});
  const post = (body,id=p.id) => create.POST(new Request('http://x',{method:'POST',body:JSON.stringify(body)}),{params:Promise.resolve({id})});
  const patch = (id,body) => one.PATCH(new Request('http://x',{method:'PATCH',body:JSON.stringify(body)}),{params:Promise.resolve({id})});
  assert.equal((await post({title:'x',owner:'bob'})).status,400);
  assert.equal((await post({title:'x',status:'later'})).status,400);
  assert.equal((await post({title:'  '})).status,400);
  assert.equal((await post({title:'x'},'00000000-0000-4000-8000-000000000000')).status,404);
  const t = await (await post({title:'  Write the brief ',owner:'claude'})).json();
  assert.equal(t.title,'Write the brief'); assert.equal(t.owner,'claude'); assert.equal(t.status,'todo'); assert.equal(t.createdBy,'human');
  assert.equal((await patch(t.id,{status:'soon'})).status,400);
  assert.equal((await patch(t.id,{owner:'iris'})).status,400);
  assert.equal((await patch(t.id,{})).status,400);
  const u = await (await patch(t.id,{status:'doing',notes:'first draft'})).json();
  assert.equal(u.status,'doing'); assert.equal(u.notes,'first draft'); assert.equal(u.title,'Write the brief'); assert.equal(u.owner,'claude');
  assert.equal((await patch(t.id,{archived:true})).status,200);
  const s = db.getState(p.id); assert.equal(s.tasks.length,1); assert.equal(s.tasks[0].archived,true);
  await one.DELETE(new Request('http://x',{method:'DELETE'}),{params:Promise.resolve({id:t.id})});
  assert.equal(db.getState(p.id).tasks.length,0);
});
after(()=>{ try { db.db.close(); } catch {} fs.rmSync(scratch,{recursive:true,force:true}); });
