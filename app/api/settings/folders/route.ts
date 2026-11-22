import { bad, json } from "@/lib/http";
import { CODE_ROOT, ROOM_ROOT, listRoots, loadConfig, roomSubfolders, saveConfig } from "@/lib/tools/config";

export const dynamic = "force-dynamic";

/** The owner's folder choices (Folders screen). Only reachable from the owner's own browser (127.0.0.1 / APP_PASSWORD). */
export async function GET() {
  const cfg = loadConfig();
  return json({
    readFolders: cfg.readFolders,
    workspace: cfg.workspace,
    codeFolder: process.cwd(),
    roots: listRoots().map((r) => ({ name: r.name, path: r.path, kind: r.kind })),
    roomSubfolders: roomSubfolders(),
    names: { code: CODE_ROOT, room: ROOM_ROOT },
    needsSetup: !cfg.workspace,
  });
}

export async function PUT(req: Request) {
  const body = await req.json().catch(() => ({}));
  try { saveConfig({ readFolders: body.readFolders, workspace: body.workspace }); }
  catch (e) { return bad(e instanceof Error ? e.message : String(e)); }
  return GET();
}
