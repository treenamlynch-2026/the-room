import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bad, json } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Folder picker for the owner: lists sub-folders (names only) of a path, or the drives when no path is given. */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams.get("path") || "";
  if (!p) {
    const drives = process.platform === "win32"
      ? "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((l) => `${l}:\\`).filter((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } })
      : ["/"];
    return json({ path: "", parent: null, home: os.homedir(), dirs: drives.map((d) => ({ name: d, path: d })) });
  }
  const abs = path.resolve(p);
  let list: fs.Dirent[];
  try { list = fs.readdirSync(abs, { withFileTypes: true }); } catch { return bad(`Can't open ${abs}`, 404); }
  const dirs = list.filter((d) => d.isDirectory() && !d.name.startsWith("$"))
    .map((d) => ({ name: d.name, path: path.join(abs, d.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const parent = path.dirname(abs);
  return json({ path: abs, parent: parent === abs ? "" : parent, home: os.homedir(), dirs });
}

/** Make a new folder inside the folder being browsed (so the owner can create the Room folder from the picker). */
export async function POST(req: Request) {
  const { path: p, name } = await req.json().catch(() => ({}));
  if (typeof p !== "string" || !p || typeof name !== "string" || !name.trim() || /[\\/:*?"<>|]/.test(name) || name.trim() === "..") return bad("Bad folder name");
  const target = path.join(path.resolve(p), name.trim());
  try { fs.mkdirSync(target); } catch (e) { return bad(e instanceof Error ? e.message : String(e)); }
  return json({ path: target });
}
