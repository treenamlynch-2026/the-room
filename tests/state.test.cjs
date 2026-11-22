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
// Fixed display names so owner parsing is tested the way this install uses it.
process.env.OPENAI_AGENT_NAME = 'Iris'; process.env.ANTHROPIC_AGENT_NAME = 'Claude'; process.env.HUMAN_NAME = 'Lysol';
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
// ---------- Part 2C: AI task directives + open-tasks context ----------
const codeDirectives = load('lib/directive-code.ts');
const loadDirectives = (dbStub=db) => load('lib/directives.ts',{'./db':dbStub,'./directive-code':codeDirectives,'./members':members});
const {applyDirectives} = loadDirectives();
let n = 0;
const reply = (pid,text,self='claude') => { const id = `msg-${++n}-0000`; return {id, out: applyDirectives(pid,self,{id},{},[],text)}; };
const tasks = (pid) => db.listTasks(pid);
const insertTask = (pid,id,title) => db.db.prepare("INSERT INTO tasks (id, project_id, title, created_at, updated_at) VALUES (?,?,?,?,?)").run(id,pid,title,db.now(),db.now());

test('TASK creates a todo owned by the named member, records writer and message, skips duplicates',()=>{
  const p = db.createProject('Task directive scratch');
  const r1 = reply(p.id,'Sure.\n[[TASK: Iris | Review the patch]]');
  const all = tasks(p.id); assert.equal(all.length,1);
  const t = all[0];
  assert.equal(t.owner,'chatgpt'); assert.equal(t.status,'todo'); assert.equal(t.createdBy,'claude'); assert.equal(t.sourceMessageId,r1.id);
  assert.match(r1.out,/Claude saved: Task “Review the patch” → Iris\./); assert.ok(!r1.out.includes('[[TASK'));
  const r2 = reply(p.id,'[[TASK: chatgpt |  review the PATCH  ]]','chatgpt');
  assert.equal(tasks(p.id).length,1); assert.match(r2.out,/skipped: Task “review the PATCH” already exists/);
  reply(p.id,'[[TASK: LYSOL | Buy paint | blue, matte]]');
  const paint = tasks(p.id).find(x=>x.title==='Buy paint'); assert.equal(paint.owner,'human'); assert.equal(paint.notes,'blue, matte');
  const bad = reply(p.id,'[[TASK: Bob | Something]]'); assert.equal(tasks(p.id).length,2); assert.match(bad.out,/skipped: .*unknown owner “Bob”/);
});
test('TASK_UPDATE changes given keys, ignores unknown keys, skips bad values and bad ids',()=>{
  const p = db.createProject('Task update scratch');
  reply(p.id,'[[TASK: Iris | Draft outline]]');
  const t = tasks(p.id)[0], id8 = t.id.slice(0,8);
  const r = reply(p.id,`[[TASK_UPDATE: ${id8} | status=doing | owner=claude | colour=red]]`);
  let u = db.getTask(t.id); assert.equal(u.status,'doing'); assert.equal(u.owner,'claude'); assert.equal(u.title,'Draft outline');
  assert.match(r.out,new RegExp(`saved: Task ${id8} → doing, Claude`));
  const bad = reply(p.id,`[[TASK_UPDATE: ${id8} | status=finished | notes=a=b]]`);
  u = db.getTask(t.id); assert.equal(u.status,'doing'); assert.equal(u.notes,'a=b');
  assert.match(bad.out,/skipped: Task \w{8}: invalid status “finished”/);
  insertTask(p.id,'abcd1234-0000-4000-8000-000000000001','Twin one'); insertTask(p.id,'abcd1234-0000-4000-8000-000000000002','Twin two');
  const before = JSON.stringify(tasks(p.id));
  const miss = reply(p.id,'[[TASK_UPDATE: ffffffff | status=done]]');
  const amb = reply(p.id,'[[TASK_UPDATE: abcd1234 | status=done]]');
  assert.equal(JSON.stringify(tasks(p.id)),before);
  assert.match(miss.out,/task ffffffff not found\/ambiguous/); assert.match(amb.out,/task abcd1234 not found\/ambiguous/);
});
test('TASK_ARCHIVE archives; TASK_UPDATE archived=false restores',()=>{
  const p = db.createProject('Task archive scratch');
  reply(p.id,'[[TASK: claude | Write X]]');
  const t = tasks(p.id)[0], id8 = t.id.slice(0,8);
  assert.match(reply(p.id,`[[TASK_ARCHIVE: ${id8}]]`).out,new RegExp(`Task ${id8} archived`));
  assert.equal(db.getTask(t.id).archived,true);
  assert.match(reply(p.id,`[[TASK_UPDATE: ${id8} | archived=false]]`).out,/restored/);
  assert.equal(db.getTask(t.id).archived,false);
});
test('a task id from another project is not resolvable',()=>{
  const a = db.createProject('Task project A'), b = db.createProject('Task project B');
  reply(a.id,'[[TASK: claude | Belongs to A]]');
  const t = tasks(a.id)[0], id8 = t.id.slice(0,8);
  const r = reply(b.id,`[[TASK_UPDATE: ${id8} | status=done]]\n[[TASK_ARCHIVE: ${id8}]]`);
  const after = db.getTask(t.id); assert.equal(after.status,'todo'); assert.equal(after.archived,false);
  assert.equal((r.out.match(/not found\/ambiguous/g)||[]).length,2);
});
test('TASK_DELETE deletes nothing, and the directive path never calls deleteTask',()=>{
  const p = db.createProject('Task delete scratch');
  reply(p.id,'[[TASK: claude | Keep me]]');
  const t = tasks(p.id)[0], id8 = t.id.slice(0,8);
  let deletes = 0;
  const guarded = loadDirectives(new Proxy(db,{get:(o,k)=>k==='deleteTask'?()=>{deletes++;}:o[k]}));
  guarded.applyDirectives(p.id,'claude',{id:'del-1'},{},[],`[[TASK_DELETE: ${id8}]]\n[[TASK_DELETE: ${t.id}]]\n[[TASK_UPDATE: ${id8} | delete=true]]`);
  assert.equal(deletes,0); assert.equal(tasks(p.id).length,1);
  const src = fs.readFileSync(path.join(root,'lib/directives.ts'),'utf8');
  assert.ok(!/deleteTask/.test(src),'lib/directives.ts must not reference deleteTask');
});
test('task directives inside fenced blocks and inline code do nothing',()=>{
  const p = db.createProject('Task code scratch');
  reply(p.id,'[[TASK: claude | Real one]]');
  const id8 = tasks(p.id)[0].id.slice(0,8);
  const r = reply(p.id,`Example:\n\`\`\`\n[[TASK: claude | Fenced]]\n[[TASK_ARCHIVE: ${id8}]]\n\`\`\`\nand \`[[TASK_UPDATE: ${id8} | status=done]]\` inline.`);
  assert.equal(tasks(p.id).length,1); const t = tasks(p.id)[0]; assert.equal(t.status,'todo'); assert.equal(t.archived,false);
  assert.ok(!r.out.includes('saved:'));
});
test('11 task actions in one reply: only 10 applied, the rest noted',()=>{
  const p = db.createProject('Task cap scratch');
  const lines = Array.from({length:11},(_,i)=>`[[TASK: claude | Item ${i+1}]]`).join('\n');
  const r = reply(p.id,lines);
  assert.equal(tasks(p.id).length,10); assert.ok(!tasks(p.id).some(t=>t.title==='Item 11'));
  assert.match(r.out,/skipped: 1 task action over the limit of 10 per reply ignored/);
});
test('system prompt lists open tasks with 8-char ids after decisions, before the summary; omits done/archived/empty',()=>{
  const p = db.createProject('Task context scratch');
  assert.doesNotMatch(system(p.id),/# Open tasks/);
  db.createDecision(p.id,'A decision');
  db.updateProject(p.id,{conversationSummary:'Earlier we talked.'});
  const open = db.createTask(p.id,{title:'Open thing',owner:'chatgpt',createdBy:'human'});
  const done = db.createTask(p.id,{title:'Finished thing',owner:'claude',createdBy:'human'}); db.updateTask(done.id,{status:'done'});
  const arch = db.createTask(p.id,{title:'Shelved thing',owner:'human',createdBy:'human'}); db.updateTask(arch.id,{archived:true});
  db.createTask(p.id,{title:'L'.repeat(150),owner:'human',createdBy:'human'});
  const s = system(p.id);
  assert.ok(s.includes(`- ${open.id.slice(0,8)} · todo · Iris · Open thing`));
  assert.ok(!s.includes(open.id),'only the 8-char prefix is shown, never the full id');
  assert.doesNotMatch(s,/Finished thing/); assert.doesNotMatch(s,/Shelved thing/);
  assert.ok(s.includes('L'.repeat(100)+'…') && !s.includes('L'.repeat(101)));
  const iD = s.indexOf('# Approved Decisions'), iT = s.indexOf('# Open tasks (this project)'), iS = s.indexOf('# Summary of earlier conversation');
  assert.ok(iD >= 0 && iD < iT && iT < iS,'order: decisions < tasks < summary');
  for (let i = 0; i < 42; i++) db.createTask(p.id,{title:'Bulk '+i,owner:'human',createdBy:'human'});
  assert.match(system(p.id),/\(\+4 more not shown\)/);
  db.updateTask(open.id,{status:'done'});
});
// --- Prompt-cache split: stable system prefix vs. volatile tail ---
const req = (pid, history = []) => context.buildRequest(pid,'claude',history,new AbortController().signal);
const msgs = (pid, n) => Array.from({length:n},(_,i)=>({id:'m'+i,projectId:pid,author:'human',content:'hello '+i,createdAt:new Date(2026,0,1,0,i).toISOString()}));
const split = (r) => [r.system.slice(0,r.systemVolatileFrom), r.system.slice(r.systemVolatileFrom)];
process.env.MOCK_AGENTS = '1'; process.env.MOCK_DELAY_MS = '1';
const adapters = load('lib/agents/adapters.ts',{
  '../keys':{anthropicClient:()=>null,openaiClient:()=>null,keyInfo:()=>({})},
  '../members':members,
  '../tools':{MAX_TOOL_ROUNDS:()=>0,TOOLS:[],runTool:async()=>({ok:true,text:''}),toolNote:()=>'',toolsEnabled:()=>false}});

test('cache split: stable + volatile slices concatenate back to exactly system',()=>{
  const p = db.createProject('Cache concat scratch');
  db.createDecision(p.id,'Keep it');
  db.createTask(p.id,{title:'Do a thing',owner:'claude',createdBy:'human'});
  db.updateProject(p.id,{conversationSummary:'We met.'});
  const r = req(p.id, msgs(p.id,40));
  assert.equal(typeof r.systemVolatileFrom,'number');
  const [s,v] = split(r);
  assert.equal(s + v, r.system);
  assert.ok(s.endsWith('- Keep it'),'stable slice ends exactly at the end of the last stable layer');
  assert.ok(v.startsWith('\n\n# Open tasks (this project)'),'volatile slice starts at the layer separator');
  assert.match(v,/# Summary of earlier conversation/); assert.match(v,/older messages are not shown/);
  const b = adapters.systemBlocks(r);
  assert.equal(b.length,2);
  assert.equal(b[0].cache_control?.type,'ephemeral'); assert.equal(b[1].cache_control,undefined);
  assert.equal(b[0].text + b[1].text, r.system);
});
test('cache split: changing a task or adding a message changes only the volatile slice',()=>{
  const p = db.createProject('Cache stable scratch');
  db.createDecision(p.id,'Stable decision');
  const t = db.createTask(p.id,{title:'First',owner:'claude',createdBy:'human'});
  const a = req(p.id, msgs(p.id,35));
  db.updateTask(t.id,{status:'doing',title:'First, renamed'});
  const b = req(p.id, msgs(p.id,35));
  const c = req(p.id, msgs(p.id,36)); // one more message: the "(N older messages ...)" line changes
  const [sa,va] = split(a), [sb,vb] = split(b), [sc,vc] = split(c);
  assert.equal(sb, sa); assert.equal(sc, sa);
  assert.notEqual(vb, va); assert.notEqual(vc, vb);
  assert.match(va,/\(5 older messages/); assert.match(vc,/\(6 older messages/);
});
test('cache split: no tasks, no summary, no older-messages line → field omitted, single cached block',()=>{
  const p = db.createProject('Cache none scratch');
  db.createDecision(p.id,'Only stable');
  const r = req(p.id, msgs(p.id,3));
  assert.equal(r.systemVolatileFrom, undefined); assert.ok(!('systemVolatileFrom' in r));
  const b = adapters.systemBlocks(r);
  assert.equal(b.length,1); assert.equal(b[0].text, r.system); assert.equal(b[0].cache_control?.type,'ephemeral');
});
test('complete() through the mock adapter still works with the full system string',async()=>{
  const p = db.createProject('Cache mock scratch');
  db.createTask(p.id,{title:'Mock task',owner:'claude',createdBy:'human'});
  const r = req(p.id, msgs(p.id,2));
  assert.equal(typeof r.systemVolatileFrom,'number');
  const out = await adapters.complete('claude', r);
  assert.match(out,/Mock Claude reply/); assert.match(out,/hello 1/);
});
// --- Token tracker: pricing math and spend totals ---
const pricing = load('lib/pricing.ts');
const usage = load('lib/usage.ts',{'./db':db,'./pricing':pricing});
const near = (a,b) => assert.ok(Math.abs(a-b) < 1e-9, `${a} ≈ ${b}`);
test('pricing: Claude reply with cache split, dated snapshot, unknown model, mock',()=>{
  const u = {inputTokens:33708,outputTokens:40,cacheReadTokens:1743,cacheWriteTokens:0,contextTokens:33708};
  const c = pricing.replyCost('claude-sonnet-5-5',u);
  near(c.usd, ((33708-1743)*2 + 1743*0.1 + 40*10)/1e6); assert.equal(c.estimate,false);
  const w = pricing.replyCost('claude-opus-5-5',{inputTokens:1000,outputTokens:0,cacheReadTokens:0,cacheWriteTokens:1000});
  near(w.usd, 1000*5/1e6);
  assert.equal(pricing.priceFor('gpt-6.1-sol-2026-09-29').input, 2);
  assert.equal(pricing.priceFor('gpt-6.1-solar'), null, 'prefix must end at a dash');
  assert.equal(pricing.replyCost('some-new-model',u), null);
  assert.equal(pricing.replyCost('claude-sonnet-5-5 (mock)',u).usd, 0);
});
test('pricing: older replies are estimates; OpenAI long context bills 2x in / 1.5x out',()=>{
  const old = pricing.replyCost('claude-sonnet-5-5',{inputTokens:1_000_000,outputTokens:0});
  near(old.usd, 2); assert.equal(old.estimate,true);
  const short = pricing.replyCost('gpt-6.1-sol',{inputTokens:200_000,outputTokens:1000,cacheReadTokens:100_000,contextTokens:200_000});
  near(short.usd, (100_000*2 + 100_000*0.1 + 1000*10)/1e6);
  const long = pricing.replyCost('gpt-6.1-sol',{inputTokens:300_000,outputTokens:1000,cacheReadTokens:0,contextTokens:300_000});
  near(long.usd, (300_000*4 + 1000*15)/1e6);
});
test('pricing: chat-size fill and gauge zones',()=>{
  const f = pricing.contextFill('claude-sonnet-5-5',{inputTokens:900,outputTokens:1,contextTokens:250_000});
  assert.equal(f.window,1_000_000); near(f.fill,0.25);
  assert.equal(pricing.zoneOf(0.1,pricing.FILL_ZONES),'green');
  assert.equal(pricing.zoneOf(0.25,pricing.FILL_ZONES),'yellow');
  assert.equal(pricing.zoneOf(0.7,pricing.FILL_ZONES),'red');
  assert.equal(pricing.zoneOf(0.21,pricing.COST_ZONES),'red');
  assert.equal(pricing.contextFill('claude-sonnet-5-5',{inputTokens:5000,outputTokens:1}).tokens,5000,'old replies fall back to total input');
});
test('model guide: every priced model has a label, speed and best-for; typical reply math',()=>{
  for (const [id,p] of Object.entries(pricing.PRICES)) {
    assert.ok(p.label && p.speed && p.bestFor, id+' needs label, speed, bestFor');
    assert.ok(p.input > 0 && p.output > 0 && p.window > 0, id+' needs prices and window');
  }
  near(pricing.typicalCost(pricing.PRICES['claude-sonnet-5-5']), (30_000*2 + 1_000*10)/1e6);
  near(pricing.typicalCost(pricing.PRICES['gpt-6-astra']), (30_000*10 + 1_000*50)/1e6);
});
test('spend totals: today counts new replies across projects, skips human messages, flags unpriced',()=>{
  const before = usage.usageTotal('today');
  const p1 = db.createProject('Spend scratch A'), p2 = db.createProject('Spend scratch B');
  db.insertMessage({projectId:p1.id,author:'claude',content:'a',status:'complete',model:'claude-sonnet-5-5',usage:{inputTokens:1_000_000,outputTokens:0,cacheReadTokens:0,cacheWriteTokens:0}});
  db.insertMessage({projectId:p2.id,author:'chatgpt',content:'b',status:'complete',model:'gpt-6.1-sol',usage:{inputTokens:0,outputTokens:100_000,cacheReadTokens:0}});
  db.insertMessage({projectId:p2.id,author:'chatgpt',content:'c',status:'complete',model:'mystery-model',usage:{inputTokens:10,outputTokens:10}});
  db.insertMessage({projectId:p1.id,author:'human',content:'hi',status:'complete'});
  const t = usage.usageTotal('today');
  near(t.usd - before.usd, 2 + 1);
  near(t.byAgent.claude - before.byAgent.claude, 2); near(t.byAgent.chatgpt - before.byAgent.chatgpt, 1);
  assert.equal(t.replies - before.replies, 3); assert.equal(t.unpriced - before.unpriced, 1);
  assert.ok(usage.usageTotal('all').usd >= t.usd); assert.ok(usage.usageTotal('month').usd >= t.usd);
  const now = new Date(2026,10,22,13,30);
  assert.equal(usage.rangeStart('today',now), new Date(2026,10,22).toISOString());
  assert.equal(usage.rangeStart('month',now), new Date(2026,10,1).toISOString());
  assert.equal(usage.rangeStart('all',now), null);
});
after(()=>{ try { db.db.close(); } catch {} fs.rmSync(scratch,{recursive:true,force:true}); });
