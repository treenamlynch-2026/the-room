import fs from "node:fs";
import path from "node:path";
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream, type PDFObject } from "pdf-lib";
import type { ToolCtx } from "../types";
import { ALWAYS_HIDDEN, CODE_HIDDEN, ROOM_ROOT, SHARED, listRoots, memberFolder, protectedSegment, roomSubfolders, type Root } from "./config";

/**
 * Folder tools. Paths always start with a root name ("Room Code/...", "Room/Shared/...", or a read-only folder's name).
 * Read anywhere in the roots. Write ONLY inside Room/<your own folder> and Room/Shared. Nothing can delete.
 */
export type ToolDef = {
  name: string;
  description: string;
  parameters: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
  run: (args: Record<string, unknown>, ctx?: ToolCtx) => Promise<string>;
};

const MAX_OUT = 40_000;
const MAX_ENTRIES = 500;
const MAX_PDF_BYTES = 300 * 1024 * 1024;
const MAX_WRITE = 2 * 1024 * 1024;
const TEXT_EXT = /\.(md|markdown|txt|csv|tsv|json|ya?ml|xml|html?|css|js|mjs|cjs|jsx|ts|tsx|py|cs|sql|sh|ps1|cmd|srt|vtt|ini|toml|log)$/i;
const WRITE_EXT = /\.(md|markdown|txt|csv|tsv|json|ya?ml|html?|srt|vtt)$/i;

class ToolError extends Error {}

function isInside(root: string, target: string) {
  const r = path.relative(root, target);
  return r === "" || (!r.startsWith("..") && !path.isAbsolute(r));
}
/**
 * Private paths: ALWAYS_HIDDEN anywhere; and the Room Code private bits (.env.local, data/, room.config.json…)
 * however they are reached, e.g. through a read-only folder that contains the Room's own code folder.
 */
function hiddenAbs(abs: string): boolean {
  const code = path.resolve(process.cwd());
  if (isInside(code, abs) && path.relative(code, abs).split(/[\\/]/).some((seg) => CODE_HIDDEN.test(seg))) return true;
  return false;
}
const hiddenIn = (root: Root, rel: string) => {
  const segs = rel.split(/[\\/]/).filter(Boolean);
  if (segs.some((seg) => ALWAYS_HIDDEN.test(seg))) return true;
  if (root.kind === "code" && segs.some((seg) => CODE_HIDDEN.test(seg))) return true;
  return hiddenAbs(path.resolve(root.path, ...segs));
};

function pickRoot(p: unknown): { root: Root; rest: string[]; roots: Root[] } {
  const roots = listRoots();
  const names = roots.map((r) => r.name).join(", ");
  if (typeof p !== "string" || !p.trim()) throw new ToolError(`path is required. Start it with a folder name: ${names}`);
  const raw = p.trim();
  if (path.isAbsolute(raw)) {
    const abs = path.resolve(raw);
    const root = roots.filter((r) => isInside(path.resolve(r.path), abs)).sort((a, b) => b.path.length - a.path.length)[0];
    if (!root) throw new ToolError(`Not an allowed folder. Allowed: ${names}`);
    return { root, rest: path.relative(path.resolve(root.path), abs).split(path.sep).filter(Boolean), roots };
  }
  const segs = raw.replace(/^[\\/]+/, "").split(/[\\/]+/).filter(Boolean);
  // Root names may contain spaces; match the longest name that the path starts with.
  const root = roots.filter((r) => segs.join("/").toLowerCase() === r.name.toLowerCase() || segs.join("/").toLowerCase().startsWith(r.name.toLowerCase() + "/"))
    .sort((a, b) => b.name.length - a.name.length)[0];
  if (!root) throw new ToolError(`Not an allowed folder. Allowed: ${names}`);
  const nameSegs = root.name.split("/").length;
  return { root, rest: segs.slice(nameSegs), roots };
}

/** An existing path inside the roots (symlinks resolved), or a refusal. */
export function resolveInRoots(p: unknown): { abs: string; root: Root; rel: string } {
  const { root, rest } = pickRoot(p);
  let real: string, rootReal: string;
  try { rootReal = fs.realpathSync(root.path); real = fs.realpathSync(path.resolve(root.path, ...rest)); }
  catch { throw new ToolError(`Not found: ${p}`); }
  if (!isInside(rootReal, real)) throw new ToolError(`Outside the allowed folders: ${p}`);
  const rel = path.relative(rootReal, real);
  if (root.kind === "read" && protectedSegment(rootReal)) throw new ToolError(`That folder is protected (keys, passwords or system files): ${p}`);
  if (hiddenIn(root, rel)) throw new ToolError(`That is private (keys, passwords, app data, or the Room's own conversations): ${p}`);
  return { abs: real, root, rel };
}

/** A path the calling AI may write: Room/<own folder>/... or Room/Shared/... */
function resolveForWrite(p: unknown, ctx?: ToolCtx): { abs: string; shownPath: string } {
  if (!ctx) throw new ToolError("Writing needs a known AI.");
  const own = memberFolder(ctx.agent);
  const { root, rest } = pickRoot(p);
  const allowed = `${ROOM_ROOT}/${own}/ or ${ROOM_ROOT}/${SHARED}/`;
  if (root.kind !== "room") throw new ToolError(`Read-only folder. You can only write in ${allowed}`);
  const top = rest[0]?.toLowerCase();
  if (!rest.length || (top !== own.toLowerCase() && top !== SHARED.toLowerCase()))
    throw new ToolError(`Not your folder. You can only write in ${allowed}`);
  if (rest.some((s) => s === "." || s === ".." || /[:*?"<>|]/.test(s))) throw new ToolError("Bad path.");
  const rootReal = fs.realpathSync(root.path);
  const abs = path.resolve(rootReal, ...rest);
  // The nearest existing ancestor must really be inside the allowed folder (no symlink escape).
  const area = fs.realpathSync(path.join(rootReal, rest[0]));
  let probe = path.dirname(abs);
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  if (!isInside(area, fs.realpathSync(probe))) throw new ToolError("Outside your folder.");
  if (fs.existsSync(abs) && !isInside(area, fs.realpathSync(abs))) throw new ToolError("Outside your folder.");
  return { abs, shownPath: [ROOM_ROOT, ...rest].join("/") };
}

const shown = (root: Root, rel: string) => [root.name, ...rel.split(path.sep).filter(Boolean)].join("/");
const kb = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const cap = (s: string) => (s.length > MAX_OUT ? s.slice(0, MAX_OUT) + `\n…(cut at ${MAX_OUT} characters)` : s);

type Entry = { rel: string; dir: boolean; size: number; mtime: number };
function walk(root: Root, abs: string, depth: number, maxDepth: number, out: Entry[], base: string) {
  let list: fs.Dirent[];
  try { list = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
  list.sort((a, b) => a.name.localeCompare(b.name));
  for (const d of list) {
    if (out.length >= MAX_ENTRIES) return;
    if (d.isSymbolicLink()) continue; // never follow links out of the root
    const full = path.join(abs, d.name);
    if (hiddenIn(root, path.relative(root.path, full))) continue;
    let st: fs.Stats; try { st = fs.statSync(full); } catch { continue; }
    out.push({ rel: path.relative(base, full), dir: d.isDirectory(), size: st.size, mtime: st.mtimeMs });
    if (d.isDirectory() && depth < maxDepth) walk(root, full, depth + 1, maxDepth, out, base);
  }
}

/** Decoded bytes of a page's content streams. */
function pageContent(doc: PDFDocument, idx: number): string {
  const c = doc.getPage(idx).node.Contents();
  const streams: PDFObject[] = c instanceof PDFArray ? c.asArray().map((o) => doc.context.lookup(o)!) : c ? [c] : [];
  let text = "";
  for (const s of streams) {
    if (!(s instanceof PDFRawStream)) continue;
    try { text += Buffer.from(decodePDFRawStream(s).decode()).toString("latin1") + "\n"; } catch { text += "(undecodable)Do\n"; }
  }
  return text;
}
/** Heuristic: no paint operator (images, text, fills, strokes, shadings, inline images) = probably blank. */
const PAINT = /(^|\s)(Do|Tj|TJ|'|"|f\*?|F|S|s|B\*?|b\*?|sh|BI)(\s|$)/;

async function pdfSummary(abs: string) {
  const size = fs.statSync(abs).size;
  if (size > MAX_PDF_BYTES) return { size, error: `too large to open (${kb(size)})` };
  const doc = await PDFDocument.load(fs.readFileSync(abs), { ignoreEncryption: true, updateMetadata: false });
  const n = doc.getPageCount();
  const sizes = new Map<string, number[]>(), blank: number[] = [];
  for (let i = 0; i < n; i++) {
    const { width, height } = doc.getPage(i).getSize();
    const key = `${(width / 72).toFixed(2)} x ${(height / 72).toFixed(2)} in`;
    sizes.set(key, [...(sizes.get(key) || []), i + 1]);
    if (!PAINT.test(pageContent(doc, i))) blank.push(i + 1);
  }
  return { size, pages: n, sizes, blank, title: doc.getTitle() };
}
const ranges = (nums: number[]) => {
  const out: string[] = [];
  for (let i = 0; i < nums.length; ) { let j = i; while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++; out.push(i === j ? `${nums[i]}` : `${nums[i]}-${nums[j]}`); i = j + 1; }
  return out.join(", ");
};
const slash = (rel: string) => rel.split(path.sep).join("/");

export const FS_TOOLS: ToolDef[] = [
  {
    name: "list_roots",
    description: "List the folders you can use, and which ones you may write in.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async run(_a, ctx) {
      const roots = listRoots();
      const lines = roots.map((r) => r.kind === "room"
        ? `- ${r.name} — read all; WRITE only in ${r.name}/${ctx ? memberFolder(ctx.agent) : "<your folder>"}/ and ${r.name}/${SHARED}/ (subfolders: ${roomSubfolders().join(", ")})`
        : `- ${r.name} — read-only${r.kind === "code" ? " (this app's own code; keys and conversations hidden)" : ""}`);
      if (!roots.some((r) => r.kind === "room")) lines.push("(No Room folder chosen yet, so nothing can be written. The owner picks it with the Folders button.)");
      return lines.join("\n");
    },
  },
  {
    name: "list_dir",
    description: "List files and folders. path starts with a root name, e.g. \"Room/Shared\" or \"Room Code/lib\". recursive walks up to 4 levels (max 500 entries).",
    parameters: { type: "object", properties: { path: { type: "string" }, recursive: { type: "boolean" } }, required: ["path"], additionalProperties: false },
    async run(a) {
      const { abs, root, rel } = resolveInRoots(a.path);
      if (!fs.statSync(abs).isDirectory()) throw new ToolError("That is a file, not a folder. Use pdf_info or read_text.");
      const out: Entry[] = [];
      walk(root, abs, 1, a.recursive ? 4 : 1, out, abs);
      const lines = out.map((e) => `${e.dir ? "[dir] " : ""}${slash(e.rel)}${e.dir ? "/" : `  (${kb(e.size)}, ${new Date(e.mtime).toISOString().slice(0, 10)})`}`);
      return cap(`${shown(root, rel)}/ — ${out.length} entries${out.length >= MAX_ENTRIES ? " (list cut at 500; narrow the path)" : ""}\n` + lines.join("\n"));
    },
  },
  {
    name: "read_text",
    description: "Read a text file (md, txt, csv, json, code, etc.). Returns up to max_chars (default 20000, max 40000) starting at offset.",
    parameters: { type: "object", properties: { path: { type: "string" }, offset: { type: "integer" }, max_chars: { type: "integer" } }, required: ["path"], additionalProperties: false },
    async run(a) {
      const { abs, root, rel } = resolveInRoots(a.path);
      if (!TEXT_EXT.test(abs)) throw new ToolError("Not a text file. Use pdf_info for PDFs.");
      const text = fs.readFileSync(abs, "utf8");
      const off = Math.max(0, Number(a.offset) || 0), max = Math.min(MAX_OUT, Math.max(1, Number(a.max_chars) || 20000));
      const part = text.slice(off, off + max);
      return `${shown(root, rel)} — characters ${off}-${off + part.length} of ${text.length}\n${part}`;
    },
  },
  {
    name: "pdf_info",
    description: "Inspect one PDF: file size, page count, page sizes in inches, and pages that look blank (heuristic: nothing drawn on them).",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
    async run(a) {
      const { abs, root, rel } = resolveInRoots(a.path);
      if (!/\.pdf$/i.test(abs)) throw new ToolError("Not a PDF.");
      const s = await pdfSummary(abs);
      if (s.error) return `${shown(root, rel)}: ${s.error}`;
      return [
        shown(root, rel),
        `Size: ${kb(s.size)} · Pages: ${s.pages}${s.title ? ` · Title: ${s.title}` : ""}`,
        `Page sizes: ${[...s.sizes!].map(([k, v]) => `${k} (pages ${ranges(v)})`).join("; ")}`,
        `Look blank (${s.blank!.length}): ${s.blank!.length ? ranges(s.blank!) : "none"}`,
      ].join("\n");
    },
  },
  {
    name: "pdf_inventory",
    description: "Inventory every PDF under a folder (up to 4 levels deep, max 150 PDFs): pages, size, page size, blank-looking page count.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
    async run(a) {
      const { abs, root, rel } = resolveInRoots(a.path);
      if (!fs.statSync(abs).isDirectory()) throw new ToolError("Give a folder. Use pdf_info for one PDF.");
      const all: Entry[] = [];
      walk(root, abs, 1, 4, all, abs);
      const pdfs = all.filter((e) => !e.dir && /\.pdf$/i.test(e.rel)).slice(0, 150);
      const rows: string[] = [];
      for (const p of pdfs) {
        try {
          const s = await pdfSummary(path.join(abs, p.rel));
          rows.push(s.error ? `- ${slash(p.rel)}: ${s.error}`
            : `- ${slash(p.rel)}: ${s.pages} pages, ${kb(s.size)}, ${[...s.sizes!.keys()].join(" / ")}, blank-looking: ${s.blank!.length}`);
        } catch (e) { rows.push(`- ${slash(p.rel)}: could not open (${e instanceof Error ? e.message : e})`); }
      }
      return cap(`${shown(root, rel)}/ — ${pdfs.length} PDF(s)\n` + (rows.join("\n") || "(no PDFs)"));
    },
  },
  {
    name: "write_file",
    description: "Write a text file (md, txt, csv, json, yaml, html, srt) in Room/<your folder>/ or Room/Shared/. mode: \"create\" (default; fails if it exists), \"overwrite\", or \"append\". Folders are created as needed. Cannot delete.",
    parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" }, mode: { type: "string", enum: ["create", "overwrite", "append"] } }, required: ["path", "content"], additionalProperties: false },
    async run(a, ctx) {
      const { abs, shownPath } = resolveForWrite(a.path, ctx);
      if (!WRITE_EXT.test(abs)) throw new ToolError("Only text files: .md .txt .csv .tsv .json .yaml .html .srt .vtt");
      const content = typeof a.content === "string" ? a.content : "";
      if (Buffer.byteLength(content) > MAX_WRITE) throw new ToolError("Too big (2 MB max per write).");
      const mode = a.mode === "overwrite" || a.mode === "append" ? a.mode : "create";
      const exists = fs.existsSync(abs);
      if (exists && fs.statSync(abs).isDirectory()) throw new ToolError("That is a folder.");
      if (mode === "create" && exists) throw new ToolError(`Already exists: ${shownPath}. Use mode "overwrite" or "append".`);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      if (mode === "append") fs.appendFileSync(abs, content); else fs.writeFileSync(abs, content);
      return `${mode === "append" ? "Appended to" : exists ? "Overwrote" : "Created"} ${shownPath} (${kb(fs.statSync(abs).size)})`;
    },
  },
  {
    name: "make_folder",
    description: "Create a folder in Room/<your folder>/ or Room/Shared/.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
    async run(a, ctx) {
      const { abs, shownPath } = resolveForWrite(a.path, ctx);
      if (fs.existsSync(abs)) return `Already exists: ${shownPath}`;
      fs.mkdirSync(abs, { recursive: true });
      return `Created folder ${shownPath}`;
    },
  },
];

export const isToolError = (e: unknown) => e instanceof ToolError;
