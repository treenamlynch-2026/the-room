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
after(()=>{ try { db.db.close(); } catch {} fs.rmSync(scratch,{recursive:true,force:true}); });
