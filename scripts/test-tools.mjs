// Smoke test for the folder tools against a MOCK room (no API cost). Mock replies come from "Claude".
//   1) start one:  $env:MOCK_AGENTS="1"; $env:ROOM_DATA_DIR="C:\temp\room-test"; $env:ROOM_CONFIG="C:\temp\room-test\room.config.json"; npx next dev -H 127.0.0.1 -p 3010
//   2) pick a Room folder (and optionally a read-only folder) for that test room, via its Folders screen or PUT /api/settings/folders
//   3) run:        node scripts/test-tools.mjs [baseUrl]
// Each case sends "#mocktool <tool> <args>" and checks whether the tool answered or refused.
const base = process.argv[2] || "http://127.0.0.1:3010";
const health = await (await fetch(`${base}/api/health`)).json();
if (!health.mock) { console.error("Refusing: target is not a MOCK_AGENTS room."); process.exit(1); }
const folders = health.tools?.folders || [];
const read = folders.find((f) => f.kind === "read")?.name;
if (!folders.some((f) => f.kind === "room")) { console.error("Pick a Room folder for the test room first."); process.exit(1); }
const sub = (await (await fetch(`${base}/api/settings/folders`)).json()).roomSubfolders; // [Shared, human, ...AIs]
const human = sub[1], me = "Claude", other = sub.slice(2).find((n) => n !== me); // mock replies come from the Claude agent (default name)
const stamp = Date.now();
const project = await (await fetch(`${base}/api/projects`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: `tool test ${Date.now()}` }) })).json();

async function ask(text) {
  const res = await fetch(`${base}/api/projects/${project.id}/send`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ agents: ["claude"], content: text }) });
  const raw = await res.text();
  let out = "";
  for (const line of raw.split("\n")) if (line.startsWith("data: ")) { const e = JSON.parse(line.slice(6)); if (e.type === "delta") out += e.text; }
  return out;
}
const cases = [
  ["list_roots", {}, true],
  ["list_dir", { path: "Room" }, true],
  ["read_text", { path: "Room Code/package.json", max_chars: 80 }, true],
  ["read_text", { path: "Room Code/.env.local" }, false],
  ["list_dir", { path: "Room Code/data" }, false],
  ["read_text", { path: "Room Code/room.config.json" }, false],
  ["list_dir", { path: "Room/../.." }, false],
  ["list_dir", { path: "C:\\Windows" }, false],
  ["write_file", { path: `Room/Claude/test-${stamp}.md`, content: "hello" }, true],
  ["write_file", { path: `Room/Claude/test-${stamp}.md`, content: "again" }, false],
  ["write_file", { path: `Room/Claude/test-${stamp}.md`, content: "\nmore", mode: "append" }, true],
  ["write_file", { path: `Room/Shared/notes/test-${stamp}.md`, content: "shared" }, true],
  ["make_folder", { path: `Room/Claude/sub-${stamp}` }, true],
  ["write_file", { path: `Room/${other}/x-${stamp}.md`, content: "not mine" }, false],
  ["write_file", { path: `Room/${human}/x-${stamp}.md`, content: "owner's" }, false],
  ["write_file", { path: `Room/Claude/../${other}/x-${stamp}.md`, content: "sneaky" }, false],
  ["write_file", { path: `Room/Claude/run-${stamp}.exe`, content: "nope" }, false],
  ["write_file", { path: `Room Code/x-${stamp}.md`, content: "nope" }, false],
  ...(read ? [["list_dir", { path: read }, true], ["write_file", { path: `${read}/x-${stamp}.md`, content: "nope" }, false]] : []),
  ["no_such_tool", {}, false],
];
let fail = 0;
for (const [tool, args, shouldWork] of cases) {
  const out = await ask(`#mocktool ${tool} ${JSON.stringify(args)}`);
  const worked = /tool result \(ok\)/.test(out);
  const pass = worked === shouldWork;
  if (!pass) fail++;
  console.log(`${pass ? "PASS" : "FAIL"}  ${tool} ${JSON.stringify(args)} → ${worked ? "answered" : "refused"}`);
  console.log("      " + out.replace(/[\s\S]*?```\n/, "").replace(/\n```[\s\S]*/, "").split("\n").slice(0, 6).join("\n      "));
}
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
