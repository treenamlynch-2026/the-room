// Protected folders (AppData, .ssh, .aws, Windows…) must be refused as read-only folders.
// Run against a MOCK room started with ROOM_CONFIG pointing at a scratch config (see test-tools.mjs), then:
//   $env:ROOM_CONFIG="<same scratch config path>"; node scripts/test-protected-folders.mjs [baseUrl]
// Uses a temp folder it creates and removes (next to the config file, or ROOM_TEST_TMP); restores the room's config file at the end.
import fs from "node:fs";
import path from "node:path";

const base = process.argv[2] || "http://127.0.0.1:3010";
const cfgPath = process.env.ROOM_CONFIG;
const health = await (await fetch(`${base}/api/health`)).json();
if (!health.mock) { console.error("Refusing: target is not a MOCK_AGENTS room."); process.exit(1); }
if (!cfgPath || !fs.existsSync(cfgPath)) { console.error("Set ROOM_CONFIG to the test room's config file."); process.exit(1); }

const H = { "content-type": "application/json", origin: base };
const original = fs.readFileSync(cfgPath, "utf8");
const current = await (await fetch(`${base}/api/settings/folders`)).json();
const workspace = current.workspace;
// Not os.tmpdir(): on Windows that is inside AppData, which is itself protected and would make every case refuse.
const scratch = process.env.ROOM_TEST_TMP || path.dirname(path.resolve(cfgPath));
const tmp = fs.mkdtempSync(path.join(scratch, "room-protected-"));
const mk = (...p) => { const d = path.join(tmp, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
let fail = 0;
const check = (name, pass, detail = "") => { if (!pass) fail++; console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`); };

async function put(readFolders) {
  const r = await fetch(`${base}/api/settings/folders`, { method: "PUT", headers: H, body: JSON.stringify({ readFolders, workspace }) });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, error: body.error || "" };
}
async function tool(t, args) {
  const p = await (await fetch(`${base}/api/projects`, { method: "POST", headers: H, body: JSON.stringify({ name: `protected test ${Date.now()}` }) })).json();
  const raw = await (await fetch(`${base}/api/projects/${p.id}/send`, { method: "POST", headers: H, body: JSON.stringify({ agents: ["claude"], content: `#mocktool ${t} ${JSON.stringify(args)}` }) })).text();
  let out = "";
  for (const l of raw.split("\n")) if (l.startsWith("data: ")) { const e = JSON.parse(l.slice(6)); if (e.type === "delta") out += e.text; }
  return { ok: /tool result \(ok\)/.test(out), text: out.replace(/[\s\S]*?```\n/, "").replace(/\n```[\s\S]*/, "") };
}

try {
  const appData = mk("AppData"), deep = mk("AppData", "Roaming", "x"), aws = mk(".aws"), sshKeys = mk(".ssh", "keys"), ok = mk("ok-folder");
  fs.writeFileSync(path.join(tmp, ".ssh", "id_test.txt"), "not a real key");
  let linked = true;
  try { fs.symlinkSync(path.join(tmp, ".ssh"), path.join(ok, "link"), "junction"); } catch (e) { linked = false; console.log(`SKIP  junction could not be created: ${e.message}`); }

  for (const [label, dir, word] of [["AppData", appData, "AppData"], ["AppData/Roaming/x", deep, "AppData"], [".aws", aws, ".aws"], [".ssh/keys", sshKeys, ".ssh"]]) {
    const r = await put([dir]);
    check(`save ${label} refused`, r.status === 400 && r.error.includes(word), `${r.status} ${r.error.slice(0, 90)}`);
  }
  const rOk = await put([ok]);
  check("save ok-folder accepted", rOk.status === 200, String(rOk.status));

  const roots = (await (await fetch(`${base}/api/settings/folders`)).json()).roots;
  const okRoot = roots.find((r) => r.kind === "read" && path.resolve(r.path) === path.resolve(ok))?.name;
  check("ok-folder shows as a root", !!okRoot, okRoot || "missing");
  if (linked && okRoot) {
    const viaLink = await tool("list_dir", { path: `${okRoot}/link` });
    check("reading through junction to .ssh refused", !viaLink.ok, viaLink.text.split("\n")[0]);
    const listing = await tool("list_dir", { path: okRoot });
    check("junction not listed inside ok-folder", listing.ok && !/\blink\b/.test(listing.text), listing.text.split("\n").slice(0, 3).join(" | "));
  }

  // An old config written by hand (bypasses saveConfig) must still not expose a protected folder.
  fs.writeFileSync(cfgPath, JSON.stringify({ readFolders: [appData, ok], workspace }, null, 2));
  const lr = await tool("list_roots", {});
  check("hand-written config: list_roots hides AppData", lr.ok && !lr.text.includes("AppData") && lr.text.includes("ok-folder"), lr.text.split("\n").join(" | ").slice(0, 160));
  const direct = await tool("list_dir", { path: appData });
  check("hand-written config: AppData path refused", !direct.ok, direct.text.split("\n")[0]);
} finally {
  fs.writeFileSync(cfgPath, original);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
