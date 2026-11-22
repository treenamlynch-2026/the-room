import fs from "node:fs";
import path from "node:path";
import { AGENT_IDS, AGENT_NAME, HUMAN_NAME } from "../members";
import type { AgentId } from "../types";

/**
 * Folder access, chosen by the Room's owner in the app (Folders button). Nothing is hardcoded.
 * Saved to room.config.json (NOT in git: it holds local paths). Re-read on every call.
 *   readFolders: any number of folders the AIs may LOOK at (canon, reference files). Read-only.
 *   Room Code:   always on — the folder this app runs from (the GitHub code). Read-only; secrets hidden.
 *   workspace:   one "Room folder" the Room reads AND writes (tracking, AI notes). Inside it:
 *                one folder per AI, one for the owner, and Shared. Created automatically.
 * Nothing chosen = tools off.
 */
export type RoomConfig = { readFolders: string[]; workspace: string | null };
export type Root = { name: string; path: string; kind: "read" | "room" | "code" };
export const ROOM_ROOT = "Room";
export const CODE_ROOT = "Room Code";
/** Inside Room Code these are never shown or readable: keys, conversations, local paths, build output. */
export const CODE_HIDDEN = /^(\.env.*|data|node_modules|\.git|\.next|room\.config\.json|.*\.log|.*\.db.*|Claude outputs)$/i;
/**
 * Hidden in EVERY folder the AIs can read, whatever the owner picked (even a whole drive):
 * keys, passwords, browser/app data, system folders.
 */
export const ALWAYS_HIDDEN = /^(\.env.*|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.git-credentials|\.npmrc|\.netrc|AppData|Application Data|Local Settings|\$Recycle\.Bin|System Volume Information|Windows|pagefile\.sys|hiberfil\.sys|swapfile\.sys|.*\.(pem|key|pfx|p12|kdbx|ppk)|id_(rsa|dsa|ecdsa|ed25519).*|credentials(\.json)?|secrets?(\.json|\.ya?ml)?)$/i;

/** The first ALWAYS_HIDDEN segment in a folder's own path (resolved and real/symlink-resolved forms), or null. */
export function protectedSegment(p: string): string | null {
  const forms = new Set<string>([path.resolve(p)]);
  try { forms.add(fs.realpathSync(p)); } catch { /* missing path: resolved form is still checked */ }
  for (const f of forms)
    for (const seg of f.split(/[\\/]+/).filter(Boolean))
      if (ALWAYS_HIDDEN.test(seg)) return seg;
  return null;
}
export const SHARED = "Shared";

export const CONFIG_PATH = () => path.resolve(process.env.ROOM_CONFIG || path.join(process.cwd(), "room.config.json"));
const isDir = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

export function loadConfig(): RoomConfig {
  let raw: Partial<RoomConfig> & { readFolders?: unknown };
  try { raw = JSON.parse(fs.readFileSync(CONFIG_PATH(), "utf8")); } catch { return { readFolders: [], workspace: null }; }
  const readFolders = (Array.isArray(raw.readFolders) ? raw.readFolders : [])
    .map((r: unknown) => (typeof r === "string" ? r : r && typeof r === "object" && typeof (r as { path?: unknown }).path === "string" ? (r as { path: string }).path : ""))
    .filter(Boolean);
  return { readFolders, workspace: typeof raw.workspace === "string" && raw.workspace.trim() ? raw.workspace : null };
}

/** Validate and save what the owner picked. Throws a plain-English message on a bad choice. */
export function saveConfig(c: { readFolders: unknown; workspace: unknown }): RoomConfig {
  const reads = [...new Set((Array.isArray(c.readFolders) ? c.readFolders : []).map((p) => (typeof p === "string" ? path.resolve(p.trim()) : "")).filter(Boolean))];
  for (const p of reads) if (!isDir(p)) throw new Error(`Not a folder: ${p}`);
  for (const p of reads) {
    const hit = protectedSegment(p);
    if (hit) throw new Error(`"${p}" is, or is inside, a protected folder ("${hit}") that can hold keys, passwords or system files. Pick a different folder.`);
  }
  const ws = typeof c.workspace === "string" && c.workspace.trim() ? path.resolve(c.workspace.trim()) : null;
  if (ws && !isDir(ws)) throw new Error(`Not a folder: ${ws}`);
  if (ws && reads.some((r) => r === ws)) throw new Error("The Room folder can't also be a read-only folder.");
  const cfg: RoomConfig = { readFolders: reads, workspace: ws };
  fs.writeFileSync(CONFIG_PATH(), JSON.stringify(cfg, null, 2));
  if (ws) ensureRoomFolders(ws);
  return cfg;
}

/** Folder name inside the Room folder for each member. */
export const memberFolder = (m: AgentId | "human") => (m === "human" ? HUMAN_NAME() : AGENT_NAME[m]).replace(/[\\/:*?"<>|]/g, "_");
export const roomSubfolders = () => [SHARED, memberFolder("human"), ...AGENT_IDS.map(memberFolder)];

/** Make sure Shared, the owner's folder and one folder per AI exist (new AIs get theirs on the next call). */
export function ensureRoomFolders(ws: string) {
  for (const f of roomSubfolders()) fs.mkdirSync(path.join(ws, f), { recursive: true });
}

/** Read-only folders get their folder's own name (made unique); the Room folder is always "Room". */
export function listRoots(): Root[] {
  const c = loadConfig();
  const used = new Set<string>([ROOM_ROOT.toLowerCase(), CODE_ROOT.toLowerCase()]);
  const roots: Root[] = [{ name: CODE_ROOT, path: process.cwd(), kind: "code" }];
  for (const p of c.readFolders) {
    if (!isDir(p)) { console.warn(`[room] read-only folder missing, skipped: ${p}`); continue; }
    const hit = protectedSegment(p);
    if (hit) { console.warn(`[room] read-only folder skipped (inside protected "${hit}"): ${p}`); continue; }
    const base = (path.basename(p) || p).replace(/[\\/]/g, "_");
    let name = base, n = 2;
    while (used.has(name.toLowerCase())) name = `${base} (${n++})`;
    used.add(name.toLowerCase());
    roots.push({ name, path: p, kind: "read" });
  }
  if (c.workspace && isDir(c.workspace)) {
    try { ensureRoomFolders(c.workspace); } catch (e) { console.error("[room] could not create Room subfolders", e); }
    roots.push({ name: ROOM_ROOT, path: c.workspace, kind: "room" });
  }
  return roots;
}

/** Room Code is always there, so the tools are always on; the owner adds the rest. */
export const toolsEnabled = () => listRoots().length > 0;
export const roomFolderSet = () => listRoots().some((r) => r.kind === "room");
