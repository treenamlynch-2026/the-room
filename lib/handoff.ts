import fs from "node:fs";
import path from "node:path";
import { listRoots, SHARED } from "./tools/config";
import { FRONT_MATTER_READ_BYTES, HANDOFF_MAX_CHARS, HANDOFF_SLUG_MAX, SECTION_LINE_CAPS } from "./handoff-limits";
import type { Decision, Task } from "./types";

/**
 * Handoffs: one markdown file per saved chat, in <Room folder>/Shared/handoff-<slug>.md.
 * Only the human's click writes one. Nothing here deletes a file or cuts text to fit a limit.
 */

export class HandoffError extends Error {
  constructor(public code: "no_room_folder" | "bad_name" | "exists" | "missing" | "over_cap" | "unsafe_path", message: string) {
    super(message);
  }
}

export type HandoffMeta = { title: string; projectId: string; projectName: string; savedAt: string };
export type HandoffListItem = { file: string; title: string; projectId: string | null; projectName: string | null; savedAt: string | null; mtimeMs: number; bytes: number };

/** handoff-<slug>.md, slug = lowercase letters/digits joined by single hyphens. */
export const HANDOFF_FILE_RE = /^handoff-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

/** Turn whatever the human typed into a safe file name. Throws HandoffError("bad_name") if nothing usable is left. */
export function handoffFileName(name: string): string {
  let s = String(name ?? "").trim().toLowerCase();
  s = s.replace(/\.md$/, "").replace(/^handoff-/, "");
  s = s.normalize("NFKD").replace(/[̀-ͯ]/g, "");
  s = s.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (s.length > HANDOFF_SLUG_MAX) throw new HandoffError("bad_name", `Name is too long (${s.length} of ${HANDOFF_SLUG_MAX} characters after cleanup).`);
  if (!s) throw new HandoffError("bad_name", "Name needs at least one letter or number.");
  const file = `handoff-${s}.md`;
  if (!HANDOFF_FILE_RE.test(file)) throw new HandoffError("bad_name", "Name could not be made safe.");
  return file;
}

/** <Room folder>/Shared, or null when no Room folder is set. */
export function handoffDir(): string | null {
  const room = listRoots().find((r) => r.kind === "room");
  if (!room) return null;
  const dir = path.join(room.path, SHARED);
  try { if (!fs.statSync(dir).isDirectory()) return null; } catch { return null; }
  return dir;
}

/** Full path of a handoff file inside `dir`. Refuses anything that isn't a plain handoff name, or a link. */
export function handoffPath(dir: string, file: string): string {
  if (!HANDOFF_FILE_RE.test(file)) throw new HandoffError("bad_name", `Not a handoff file name: ${file}`);
  const full = path.join(dir, file);
  if (path.dirname(path.resolve(full)) !== path.resolve(dir)) throw new HandoffError("unsafe_path", "Handoff path leaves the Shared folder.");
  try { if (fs.lstatSync(full).isSymbolicLink()) throw new HandoffError("unsafe_path", "Handoff file is a link; refusing."); }
  catch (e) { if (e instanceof HandoffError) throw e; }
  return full;
}

const FM_KEYS = ["title", "projectId", "projectName", "savedAt"] as const;
const oneLine = (s: string) => String(s ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();

export function buildFrontMatter(m: HandoffMeta): string {
  return ["---", ...FM_KEYS.map((k) => `${k}: ${oneLine(m[k])}`), "---", ""].join("\n");
}

/** Reads only the front-matter block at the very top. Missing or broken = empty object. */
export function parseFrontMatter(text: string): Partial<HandoffMeta> {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!m) return {};
  const out: Partial<HandoffMeta> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i < 1) continue;
    const k = line.slice(0, i).trim() as (typeof FM_KEYS)[number];
    if ((FM_KEYS as readonly string[]).includes(k)) out[k] = line.slice(i + 1).trim();
  }
  return out;
}

/** Text after the front matter. */
export function stripFrontMatter(text: string): string {
  return text.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
}

function readHead(full: string, bytes: number): string {
  const fd = fs.openSync(full, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n).toString("utf8");
  } finally { fs.closeSync(fd); }
}

/** Handoffs in `dir`: this project's first, then newest first. Reads only each file's front matter. */
export function listHandoffs(dir: string, currentProjectId?: string | null): HandoffListItem[] {
  const items: HandoffListItem[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isFile() || !HANDOFF_FILE_RE.test(e.name)) continue;
    const full = path.join(dir, e.name);
    const st = fs.statSync(full);
    let fm: Partial<HandoffMeta> = {};
    try { fm = parseFrontMatter(readHead(full, FRONT_MATTER_READ_BYTES)); } catch { /* unreadable: listed by name only */ }
    items.push({ file: e.name, title: fm.title || e.name.replace(/^handoff-|\.md$/g, ""), projectId: fm.projectId || null, projectName: fm.projectName || null, savedAt: fm.savedAt || null, mtimeMs: st.mtimeMs, bytes: st.size });
  }
  const when = (i: HandoffListItem) => { const t = i.savedAt ? Date.parse(i.savedAt) : NaN; return Number.isFinite(t) ? t : i.mtimeMs; };
  const mine = (i: HandoffListItem) => (currentProjectId && i.projectId === currentProjectId ? 1 : 0);
  return items.sort((a, b) => mine(b) - mine(a) || when(b) - when(a) || a.file.localeCompare(b.file));
}

export function readHandoff(dir: string, file: string): string {
  const full = handoffPath(dir, file);
  try { return fs.readFileSync(full, "utf8"); } catch { throw new HandoffError("missing", `Handoff not found: ${file}`); }
}

export const activeDecisions = (ds: Decision[]) => ds.filter((d) => !d.archived);
export const openTasks = (ts: Task[]) => ts.filter((t) => !t.archived && t.status !== "done");

export type SectionOverflow = { section: "decisions" | "tasks" | "ruledOut" | "openQuestions"; lines: number; cap: number };

/**
 * The Decisions and Open tasks sections, written by code from the database (no AI, nothing dropped).
 * Every line is kept; going over a line cap is reported in `overflow` for the human to decide.
 */
export function codeSections(decisions: Decision[], tasks: Task[], ownerName: (o: string) => string = (o) => o) {
  const ds = activeDecisions(decisions);
  const ts = openTasks(tasks);
  const day = (iso: string) => String(iso ?? "").slice(0, 10);
  const dLines = ds.map((d) => `- ${day(d.createdAt)}: ${oneLine(d.text)}`);
  const tLines = ts.map((t) => `- ${day(t.createdAt)} [${t.status}] (${ownerName(t.owner)}) ${oneLine(t.title)}`);
  const overflow: SectionOverflow[] = [];
  if (dLines.length > SECTION_LINE_CAPS.decisions) overflow.push({ section: "decisions", lines: dLines.length, cap: SECTION_LINE_CAPS.decisions });
  if (tLines.length > SECTION_LINE_CAPS.tasks) overflow.push({ section: "tasks", lines: tLines.length, cap: SECTION_LINE_CAPS.tasks });
  return {
    decisions: dLines.length ? dLines.join("\n") : "- (none)",
    tasks: tLines.length ? tLines.join("\n") : "- (none)",
    overflow,
  };
}

/** Section order in every handoff. `code` sections come from the database, the rest from the AI draft. */
export const SECTIONS = [
  { key: "whereWeStopped", heading: "Where we stopped", by: "ai" },
  { key: "decisions", heading: "Decisions", by: "code" },
  { key: "tasks", heading: "Open tasks", by: "code" },
  { key: "openQuestions", heading: "Open questions", by: "ai" },
  { key: "ruledOut", heading: "Ruled out", by: "ai" },
  { key: "settled", heading: "Settled specifics", by: "ai" },
  { key: "files", heading: "Files referenced", by: "ai" },
  { key: "nextStep", heading: "Next step", by: "ai" },
] as const;

const norm = (h: string) => h.trim().toLowerCase().replace(/[^a-z]+/g, " ").trim();

/** Split "## Heading" markdown into ordered [heading, body] pairs. Text before the first heading is kept under "". */
export function splitSections(md: string): [string, string][] {
  const out: [string, string][] = [];
  let head = "", body: string[] = [];
  for (const line of String(md ?? "").split(/\r?\n/)) {
    const m = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) { if (head || body.join("").trim()) out.push([head, body.join("\n").trim()]); head = m[1]; body = []; }
    else body.push(line);
  }
  if (head || body.join("").trim()) out.push([head, body.join("\n").trim()]);
  return out;
}

const bulletCount = (body: string) => body.split(/\r?\n/).filter((l) => /^\s*[-*]\s+\S/.test(l)).length;

/**
 * Put a handoff together in the fixed section order.
 * AI text under a code-owned heading (Decisions / Open tasks) is NOT used and is reported in `replaced`.
 * AI headings that aren't known sections are kept at the end, never dropped.
 */
export function assembleHandoff(meta: HandoffMeta, aiMarkdown: string, code: { decisions: string; tasks: string; overflow: SectionOverflow[] }) {
  const ai = splitSections(aiMarkdown);
  const byHeading = new Map<string, string>();
  const extra: [string, string][] = [];
  const replaced: string[] = [];
  for (const [h, b] of ai) {
    const sec = SECTIONS.find((s) => norm(s.heading) === norm(h));
    if (!sec) { extra.push([h, b]); continue; }
    if (sec.by === "code") { if (b.trim()) replaced.push(sec.heading); continue; }
    byHeading.set(sec.key, byHeading.has(sec.key) ? `${byHeading.get(sec.key)}\n${b}` : b);
  }
  const overflow = [...code.overflow];
  for (const key of ["ruledOut", "openQuestions"] as const) {
    const n = bulletCount(byHeading.get(key) || "");
    if (n > SECTION_LINE_CAPS[key]) overflow.push({ section: key, lines: n, cap: SECTION_LINE_CAPS[key] });
  }
  const parts = [buildFrontMatter(meta), `# ${oneLine(meta.title)}`, ""];
  for (const s of SECTIONS) {
    const body = s.key === "decisions" ? code.decisions : s.key === "tasks" ? code.tasks : (byHeading.get(s.key) || "").trim() || "- (none)";
    parts.push(`## ${s.heading}`, body, "");
  }
  for (const [h, b] of extra) parts.push(h ? `## ${h}` : "", b, "");
  const text = parts.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  return { text, overflow, replaced };
}

export function sizeCheck(text: string, cap = HANDOFF_MAX_CHARS) {
  const chars = [...String(text ?? "")].length;
  return { chars, cap, over: Math.max(0, chars - cap), ok: chars <= cap };
}

/**
 * Write a handoff. "new" never overwrites (fails if the name exists). "update" needs the file to exist
 * and copies it to <file>.prev first (replacing the previous .prev). Over the cap fails unless allowOverCap.
 */
export function writeHandoff(dir: string, opts: { file: string; mode: "new" | "update"; text: string; allowOverCap?: boolean; cap?: number }) {
  const full = handoffPath(dir, opts.file);
  const size = sizeCheck(opts.text, opts.cap);
  if (!size.ok && !opts.allowOverCap) throw new HandoffError("over_cap", `Handoff is ${size.chars} characters; the cap is ${size.cap} (${size.over} over).`);
  const exists = fs.existsSync(full);
  if (opts.mode === "new") {
    if (exists) throw new HandoffError("exists", `${opts.file} already exists. Pick another name, or choose Update.`);
    fs.writeFileSync(full, opts.text, { encoding: "utf8", flag: "wx" });
    return { file: opts.file, prev: null as string | null, ...size };
  }
  if (!exists) throw new HandoffError("missing", `${opts.file} doesn't exist yet. Use Save as new.`);
  const prev = full + ".prev";
  try { if (fs.lstatSync(prev).isSymbolicLink()) throw new HandoffError("unsafe_path", "Backup file is a link; refusing."); }
  catch (e) { if (e instanceof HandoffError) throw e; }
  fs.copyFileSync(full, prev);
  const tmp = `${full}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, opts.text, { encoding: "utf8", flag: "wx" });
  fs.renameSync(tmp, full);
  return { file: opts.file, prev: path.basename(prev), ...size };
}
