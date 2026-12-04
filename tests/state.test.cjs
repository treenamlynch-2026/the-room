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
/** Project .ts files that aren't stubbed are loaded once and shared (settings, providers, …). */
const autoLoaded = new Map();
function localTs(from, n) {
  const rel = n.startsWith('@/') ? n.slice(2) : (n.startsWith('./') || n.startsWith('../')) ? path.join(path.dirname(from), n) : null;
  if (!rel) return null;
  for (const f of [rel + '.ts', path.join(rel, 'index.ts')]) if (fs.existsSync(path.join(root, f))) return f;
  return null;
}
function load(file, stubs = {}) {
  const module = {exports:{}};
  const source = ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}
  }).outputText;
  const req = (n) => {
    if (n in stubs) return stubs[n];
    const f = localTs(file, n);
    if (!f) return require(n);
    if (!autoLoaded.has(f)) autoLoaded.set(f, load(f));
    return autoLoaded.get(f);
  };
  vm.runInNewContext(source,{module,exports:module.exports,require:req,...sandboxGlobals},{filename:file});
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
  near(t.byAgent.claude - (before.byAgent.claude ?? 0), 2); near(t.byAgent.chatgpt - (before.byAgent.chatgpt ?? 0), 1);
  assert.equal(t.replies - before.replies, 3); assert.equal(t.unpriced - before.unpriced, 1);
  assert.ok(usage.usageTotal('all').usd >= t.usd); assert.ok(usage.usageTotal('month').usd >= t.usd);
  const now = new Date(2026,10,22,13,30);
  assert.equal(usage.rangeStart('today',now), new Date(2026,10,22).toISOString());
  assert.equal(usage.rangeStart('month',now), new Date(2026,10,1).toISOString());
  assert.equal(usage.rangeStart('all',now), null);
});
// --- Handoff core (lib/handoff.ts): names, caps, front matter, code-written sections, .prev, no overwrite ---
const limits = load('lib/handoff-limits.ts');
const handoffDirScratch = path.join(scratch,'handoff-shared');
const handoffName = load('lib/handoff-name.ts',{'./handoff-limits':limits});
const handoff = load('lib/handoff.ts',{'./handoff-limits':limits,'./handoff-name':handoffName,
  './tools/config':{SHARED:'Shared',listRoots:()=>[]}});
const freshDir = (n) => { const d = path.join(handoffDirScratch,n); fs.rmSync(d,{recursive:true,force:true}); fs.mkdirSync(d,{recursive:true}); return d; };
const plain = (x) => JSON.parse(JSON.stringify(x)); // objects from the vm realm fail strict deepEqual
const meta = {title:'Paint lab plan',projectId:'p-1',projectName:'Hal',savedAt:'2026-11-27T10:00:00.000Z'};

test('handoff names are sanitised: no separators, no .., fixed prefix and extension',()=>{
  assert.equal(handoff.handoffFileName('Paint Lab: Episode 1!'),'handoff-paint-lab-episode-1.md');
  assert.equal(handoff.handoffFileName('handoff-already.md'),'handoff-already.md');
  assert.equal(handoff.handoffFileName('../../etc/passwd'),'handoff-etc-passwd.md');
  assert.equal(handoff.handoffFileName('a\\b/c'),'handoff-a-b-c.md');
  assert.equal(handoff.handoffFileName('Crêpes'),'handoff-crepes.md');
  for (const bad of ['', '   ', '...', '/', '中文']) assert.throws(()=>handoff.handoffFileName(bad),e=>e.code==='bad_name');
  assert.throws(()=>handoff.handoffFileName('x'.repeat(limits.HANDOFF_SLUG_MAX+1)),e=>e.code==='bad_name');
  assert.throws(()=>handoff.handoffPath(handoffDirScratch,'../handoff-x.md'),e=>e.code==='bad_name');
  assert.throws(()=>handoff.handoffPath(handoffDirScratch,'handoff-x.md.prev'),e=>e.code==='bad_name');
});
test('size check reports chars, cap and how much is over',()=>{
  assert.deepEqual(plain(handoff.sizeCheck('abc',5)),{chars:3,cap:5,over:0,ok:true});
  assert.deepEqual(plain(handoff.sizeCheck('abcdefg',5)),{chars:7,cap:5,over:2,ok:false});
  assert.equal(handoff.sizeCheck('x'.repeat(limits.HANDOFF_MAX_CHARS)).ok,true);
  assert.equal(handoff.sizeCheck('x'.repeat(limits.HANDOFF_MAX_CHARS+1)).over,1);
});
test('front matter round-trips and only the top block is read',()=>{
  const fm = handoff.buildFrontMatter({...meta,title:'Two\nlines'});
  assert.deepEqual(plain(handoff.parseFrontMatter(fm+'# Body\n---\ntitle: fake\n---\n')),{...meta,title:'Two lines'});
  assert.deepEqual(plain(handoff.parseFrontMatter('# no front matter')),{});
  assert.equal(handoff.stripFrontMatter(fm+'body').trim(),'body');
});
test('code-written sections keep every active decision and open task, and flag overflow instead of dropping',()=>{
  const ds = Array.from({length:limits.SECTION_LINE_CAPS.decisions+2},(_,i)=>({id:'d'+i,projectId:'p',text:'Decision '+i+'\nsecond line',archived:i===0,createdAt:'2026-11-0'+((i%9)+1)+'T00:00:00Z'}));
  const ts = [{id:'t1',projectId:'p',title:'Open one',notes:'',owner:'claude',status:'todo',archived:false,createdAt:'2026-11-20T00:00:00Z',updatedAt:''},
    {id:'t2',projectId:'p',title:'Finished',notes:'',owner:'human',status:'done',archived:false,createdAt:'2026-11-20T00:00:00Z',updatedAt:''},
    {id:'t3',projectId:'p',title:'Archived',notes:'',owner:'human',status:'blocked',archived:true,createdAt:'2026-11-20T00:00:00Z',updatedAt:''}];
  const c = handoff.codeSections(ds,ts,o=>o==='claude'?'Claude':o);
  const dl = c.decisions.split('\n');
  assert.equal(dl.length, ds.length-1);                // archived left out, nothing else dropped
  assert.ok(dl.every(l=>/^- 2026-11-\d\d: Decision \d+ second line$/.test(l)));
  assert.doesNotMatch(c.decisions,/Decision 0\b/);
  assert.equal(c.tasks,'- 2026-11-20 [todo] (Claude) Open one');
  assert.deepEqual(plain(c.overflow),[{section:'decisions',lines:ds.length-1,cap:limits.SECTION_LINE_CAPS.decisions}]);
  const empty = handoff.codeSections([],[]);
  assert.equal(empty.decisions,'- (none)'); assert.equal(empty.tasks,'- (none)');
});
test('assembled handoff uses database Decisions/tasks, keeps unknown AI sections, fixed order',()=>{
  const code = handoff.codeSections([{id:'d',projectId:'p',text:'From DB',archived:false,createdAt:'2026-11-27T00:00:00Z'}],[]);
  const ai = '## Where we stopped\nMid build.\n## Decisions\n- AI made this up\n## Next step\n- Step 2\n## Extra notes\nKeep me';
  const r = handoff.assembleHandoff(meta, ai, code);
  assert.match(r.text,/- 2026-11-27: From DB/);
  assert.doesNotMatch(r.text,/AI made this up/);
  assert.deepEqual(plain(r.replaced),['Decisions']);
  assert.match(r.text,/## Extra notes\nKeep me/);
  const order = [...r.text.matchAll(/^## (.+)$/gm)].map(m=>m[1]);
  assert.deepEqual(plain(order.slice(0,8)),['Where we stopped','Decisions','Open tasks','Open questions','Ruled out','Settled specifics','Files referenced','Next step']);
  assert.equal(handoff.parseFrontMatter(r.text).projectId,'p-1');
  const many = '## Open questions\n'+Array.from({length:limits.SECTION_LINE_CAPS.openQuestions+1},(_,i)=>'- q'+i).join('\n');
  const r2 = handoff.assembleHandoff(meta, many, code);
  assert.ok(r2.overflow.some(o=>o.section==='openQuestions'));
  assert.match(r2.text,new RegExp('- q'+limits.SECTION_LINE_CAPS.openQuestions)); // over the cap, still kept
});
test('Save as new never overwrites; Update needs an existing file and keeps one .prev',()=>{
  const d = freshDir('write');
  const f = handoff.handoffFileName('Plan');
  const w1 = handoff.writeHandoff(d,{file:f,mode:'new',text:'v1'});
  assert.equal(w1.prev,null);
  assert.throws(()=>handoff.writeHandoff(d,{file:f,mode:'new',text:'v2'}),e=>e.code==='exists');
  assert.equal(fs.readFileSync(path.join(d,f),'utf8'),'v1');
  assert.throws(()=>handoff.writeHandoff(d,{file:'handoff-nope.md',mode:'update',text:'x'}),e=>e.code==='missing');
  handoff.writeHandoff(d,{file:f,mode:'update',text:'v2'});
  assert.equal(fs.readFileSync(path.join(d,f),'utf8'),'v2');
  assert.equal(fs.readFileSync(path.join(d,f+'.prev'),'utf8'),'v1');
  handoff.writeHandoff(d,{file:f,mode:'update',text:'v3'});
  assert.equal(fs.readFileSync(path.join(d,f+'.prev'),'utf8'),'v2');  // one .prev, replaced
  assert.deepEqual(fs.readdirSync(d).sort(),[f,f+'.prev'].sort());           // no temp files left, nothing else written
});
test('over the cap is refused unless the human chose Save anyway; nothing is cut',()=>{
  const d = freshDir('cap');
  const big = 'x'.repeat(limits.HANDOFF_MAX_CHARS+5);
  assert.throws(()=>handoff.writeHandoff(d,{file:'handoff-big.md',mode:'new',text:big}),e=>e.code==='over_cap');
  assert.equal(fs.existsSync(path.join(d,'handoff-big.md')),false);
  const w = handoff.writeHandoff(d,{file:'handoff-big.md',mode:'new',text:big,allowOverCap:true});
  assert.equal(w.over,5);
  assert.equal(fs.readFileSync(path.join(d,'handoff-big.md'),'utf8').length,big.length);
});
test('listing reads front matter only, skips .prev and non-handoffs, puts this project first then newest',()=>{
  const d = freshDir('list');
  const put = (f,m,body='') => fs.writeFileSync(path.join(d,f),handoff.buildFrontMatter(m)+body);
  put('handoff-old-mine.md',{...meta,title:'Old mine',savedAt:'2026-01-01T00:00:00Z'});
  put('handoff-new-other.md',{...meta,title:'New other',projectId:'p-2',savedAt:'2026-11-26T00:00:00Z'});
  put('handoff-mid-other.md',{...meta,title:'Mid other',projectId:'p-2',savedAt:'2026-06-01T00:00:00Z'});
  fs.writeFileSync(path.join(d,'handoff-no-fm.md'),'# plain');
  fs.writeFileSync(path.join(d,'handoff-old-mine.md.prev'),'old');
  fs.writeFileSync(path.join(d,'notes.md'),'not a handoff');
  const l = handoff.listHandoffs(d,'p-1');
  assert.equal(l[0].title,'Old mine');
  assert.deepEqual(plain(l.map(i=>i.file).filter(f=>f!=='handoff-no-fm.md')),['handoff-old-mine.md','handoff-new-other.md','handoff-mid-other.md']);
  assert.ok(l.find(i=>i.file==='handoff-no-fm.md' && i.title==='no-fm' && i.projectId===null));
  assert.equal(l.length,4);
  assert.throws(()=>handoff.readHandoff(d,'handoff-missing.md'),e=>e.code==='missing');
  assert.match(handoff.readHandoff(d,'handoff-old-mine.md'),/title: Old mine/);
});
test('handoffDir is null without a Room folder',()=>{ assert.equal(handoff.handoffDir(),null); });
// --- Step 2: draft input + save route (server rebuilds Decisions/tasks, re-checks overwrite and cap) ---
const roomScratch = path.join(scratch,'handoff-room'); fs.mkdirSync(path.join(roomScratch,'Shared'),{recursive:true});
const handoffRoom = load('lib/handoff.ts',{'./handoff-limits':limits,'./handoff-name':handoffName,
  './tools/config':{SHARED:'Shared',listRoots:()=>[{name:'Room',path:roomScratch,kind:'room'}]}});
const draftLib = load('lib/handoff-draft.ts',{'./members':members,'./handoff-limits':limits,'./handoff':handoffRoom});
const http = load('lib/http.ts');
const routeStubs = {'@/lib/db':db,'@/lib/http':http,'@/lib/handoff':handoffRoom,'@/lib/handoff-name':handoffName,'@/lib/handoff-limits':limits,'@/lib/handoff-draft':draftLib};
const saveRoute = load('app/api/projects/[id]/handoff/route.ts',routeStubs);
let draftCalls = 0;
const draftRoute = load('app/api/projects/[id]/handoff/draft/route.ts',{...routeStubs,'@/lib/agents/adapters':{complete:async(agent,req)=>{draftCalls++;return '## Where we stopped\n- Mid test\n## Decisions\n- invented by AI';}}});
const call = (mod,id,body,method='POST') => mod[method](new Request('http://x',method==='GET'?{}:{method,body:JSON.stringify(body)}),{params:Promise.resolve({id})});

test('draft input: summary + recent window, sized and never cut; system prompt excludes Room info',()=>{
  const p = db.createProject('Draft input scratch');
  for (let i=0;i<5;i++) db.insertMessage({projectId:p.id,author:i%2?'claude':'human',content:'msg '+i,status:'complete'});
  const s = db.getState(p.id);
  const inp = draftLib.draftInput(s,{recent:3});
  assert.equal(inp.messages,3);
  assert.match(inp.text,/msg 4/); assert.doesNotMatch(inp.text,/msg 1\b/);
  assert.equal(inp.cap,limits.DRAFT_INPUT_MAX_CHARS);
  const sys = draftLib.draftSystem(false);
  assert.match(sys,/ONLY this chat/); assert.match(sys,/Do NOT write Decisions or Open tasks/);
  const big = draftLib.draftInput(s,{currentHandoff:'x'.repeat(limits.DRAFT_INPUT_MAX_CHARS)});
  assert.ok(big.over>0); assert.ok(big.text.includes('x'.repeat(limits.DRAFT_INPUT_MAX_CHARS)));
});
test('draft route: one AI call, writes nothing; save route uses DB decisions, refuses overwrite, keeps .prev',async()=>{
  const p = db.createProject('Save route scratch');
  db.createDecision(p.id,'Real decision from DB');
  const before = fs.readdirSync(path.join(roomScratch,'Shared')).length;
  draftCalls = 0;
  const d = await call(draftRoute,p.id,{title:'Route test'});
  assert.equal(d.status,200); assert.equal(draftCalls,1);
  const dj = await d.json();
  assert.match(dj.preview,/Real decision from DB/); assert.doesNotMatch(dj.preview,/invented by AI/);
  assert.equal(fs.readdirSync(path.join(roomScratch,'Shared')).length,before); // draft wrote nothing
  // the browser cannot smuggle decisions in: aiMarkdown's Decisions section is ignored
  let r = await call(saveRoute,p.id,{title:'Route test',mode:'new',aiMarkdown:'## Decisions\n- fake\n## Next step\n- go'});
  assert.equal(r.status,200);
  const file = (await r.json()).file; assert.equal(file,'handoff-route-test.md');
  const saved = fs.readFileSync(path.join(roomScratch,'Shared',file),'utf8');
  assert.match(saved,/Real decision from DB/); assert.doesNotMatch(saved,/- fake/);
  assert.equal(handoff.parseFrontMatter(saved).projectId,p.id);
  r = await call(saveRoute,p.id,{title:'Route test',mode:'new',aiMarkdown:'x'}); assert.equal(r.status,409);
  r = await call(saveRoute,p.id,{title:'x',mode:'update',file:'../evil.md',aiMarkdown:'x'}); assert.equal(r.status,400);
  r = await call(saveRoute,p.id,{title:'Route test',mode:'update',file,aiMarkdown:'y'.repeat(limits.HANDOFF_MAX_CHARS)}); assert.equal(r.status,413);
  r = await call(saveRoute,p.id,{title:'Route test',mode:'update',file,aiMarkdown:'## Next step\n- v2'}); assert.equal(r.status,200);
  assert.equal(fs.readFileSync(path.join(roomScratch,'Shared',file+'.prev'),'utf8'),saved);
  const list = await (await call(saveRoute,p.id,null,'GET')).json();
  assert.equal(list.roomFolder,true); assert.equal(list.items[0].file,file);
  r = await call(draftRoute,p.id,{updateFile:'handoff-not-there.md'}); assert.equal(r.status,404);
});
after(()=>{ try { db.db.close(); } catch {} fs.rmSync(scratch,{recursive:true,force:true}); });

// ---------- seats (Options › AIs) and limits (Options › Limits) ----------
/** Compare values across the vm boundary (arrays/objects from the sandbox have other prototypes). */
const same = (a, b, m) => assert.equal(JSON.stringify(a), JSON.stringify(b), m);
const settings = autoLoaded.get('lib/settings.ts') || load('lib/settings.ts');
test('seats: fresh install keeps Claude + ChatGPT on; Grok and Gemini are listed but off',()=>{
  const s = settings.normalize({});
  same(s.seats.filter(x=>x.enabled).map(x=>x.id),['claude','chatgpt']);
  same(s.seats.filter(x=>!x.enabled).map(x=>x.id),['grok','gemini']);
  assert.equal(s.seats.find(x=>x.id==='chatgpt').name,'Iris','display name from OPENAI_AGENT_NAME');
});
test('seats: swap Iris out, Grok + Gemini in, add a custom AI; bad input is refused',()=>{
  const s = settings.normalize({seats:[{id:'claude',provider:'anthropic',model:'claude-sonnet-5-5'},{id:'grok',provider:'xai',model:'grok-4.7'},{id:'gemini',provider:'gemini',model:'gemini-4-argon'},{id:'chatgpt',provider:'openai',model:'gpt-6.1-sol',enabled:false},{id:'mistral-1',name:'Mia',provider:'xai',model:'grok-4.20'}]},true);
  same(s.seats.filter(x=>x.enabled).map(x=>x.id),['claude','grok','gemini','mistral-1']);
  assert.equal(s.seats.find(x=>x.id==='chatgpt').name,'Iris','switched-off AI keeps its name for old messages');
  assert.throws(()=>settings.normalize({seats:[{id:'Bad Id',provider:'xai',model:'x'}]},true),/lowercase/);
  assert.throws(()=>settings.normalize({seats:[{id:'zed',provider:'nope',model:'x'}]},true),/unknown provider/);
  assert.throws(()=>settings.normalize({seats:[{id:'claude',provider:'anthropic',model:'m',enabled:false}]},true),/at least one/);
  assert.throws(()=>settings.normalize({seats:[{id:'claude',name:'Max',provider:'anthropic',model:'m'},{id:'grok',name:'max',provider:'xai',model:'m'}]},true),/same name/);
  assert.throws(()=>settings.normalize({seats:[{id:'human',provider:'xai',model:'m'}]},true));
});
test('settings save round-trip: seats switch on/off, room rules name every AI that is on',()=>{
  settings.saveSettings({seats:[{id:'claude',provider:'anthropic',model:'claude-sonnet-5-5'},{id:'grok',provider:'xai',model:'grok-4.7'},{id:'gemini',provider:'gemini',model:'gemini-4-argon'},{id:'chatgpt',provider:'openai',model:'gpt-6.1-sol',enabled:false}]});
  try {
    const p = db.createProject('Seat scratch');
    const sys = system(p.id);
    assert.match(sys,/You are Claude, one of 3 AI collaborators/);
    assert.match(sys,/Grok and Gemini/);
    assert.doesNotMatch(sys,/Iris/,'a switched-off AI is not described as in the room');
    assert.equal(db.getProject(p.id).models.grok,'grok-4.7');
    db.updateProject(p.id,{model:{seat:'grok',value:'grok-4.20'}});
    db.updateProject(p.id,{model:{seat:'gemini',value:'gemini-4-argon',deep:true}});
    db.updateProject(p.id,{model:{seat:'nobody',value:'x'}});
    const pr = db.getProject(p.id);
    assert.equal(pr.models.grok,'grok-4.20'); assert.equal(pr.deepModels.gemini,'gemini-4-argon'); assert.equal(pr.models.nobody,undefined);
    const r = reply(p.id,'[[TASK: Gemini | Check the numbers]]');
    assert.match(r.out,/Check the numbers.*Gemini/);
  } finally { settings.saveSettings({seats:settings.defaultSeats(),limits:settings.defaultLimits()}); }
});
test('limits: token and dollar limits, stricter wins; session budget blocks and caps output',()=>{
  const lim = load('lib/limits.ts',{'./db':db,'./pricing':pricing,'./settings':settings});
  const base = settings.getSettings();
  const put = (limits) => settings.saveSettings({seats:base.seats,limits:{...settings.defaultLimits(),...limits}});
  try {
    put({});
    same(lim.replyLimits('claude-sonnet-5-5',50_000,0),{maxInputTokens:undefined,maxOutputTokens:undefined});
    put({perReply:{inTokens:100_000,outTokens:4000,inUsd:0.1,outUsd:null}}); // $0.10 at $2/M = 50K tokens < 100K
    let r = lim.replyLimits('claude-sonnet-5-5',40_000,0);
    assert.equal(r.maxInputTokens,50_000); assert.equal(r.maxOutputTokens,4000);
    r = lim.replyLimits('claude-sonnet-5-5',60_000,0);
    assert.match(r.block,/input limit of 50K/);
    r = lim.replyLimits('mystery-model',60_000,0);
    assert.equal(r.block,undefined,'no price: only the token limits apply'); assert.equal(r.maxInputTokens,100_000);
    put({perReply:{inTokens:null,outTokens:null,inUsd:null,outUsd:0.05}}); // $0.05 at $6/M output (grok) ≈ 8333
    assert.equal(lim.replyLimits('grok-4.7',1000,0).maxOutputTokens,8333);
    put({session:{usd:1,startedAt:new Date(0).toISOString()}});
    assert.match(lim.replyLimits('claude-sonnet-5-5',1000,1.2).block,/spent \$1\.20 of its \$1\.00/);
    // $1 left, reading 100K on Sonnet = $0.20 → $0.80 left for writing at $10/M = 80K tokens; two AIs at once split it
    assert.equal(lim.replyLimits('claude-sonnet-5-5',100_000,0).maxOutputTokens,80_000);
    assert.equal(lim.replyLimits('claude-sonnet-5-5',100_000,0,2).maxOutputTokens,30_000);
    assert.match(lim.replyLimits('claude-sonnet-5-5',600_000,0).block,/more than the \$1\.00 left/);
    assert.ok(lim.estimateInputTokens({system:'x'.repeat(4000),turns:[{role:'user',content:[{type:'text',text:'y'.repeat(400)},{type:'image',mime:'image/png',data:''}]}]}) === 1000+100+1600);
  } finally { settings.saveSettings({seats:base.seats,limits:settings.defaultLimits()}); }
});
