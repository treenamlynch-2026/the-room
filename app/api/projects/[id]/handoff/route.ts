import { getState } from "@/lib/db";
import { bad, json, type Ctx } from "@/lib/http";
import { assembleHandoff, codeSections, handoffDir, handoffFileName, HandoffError, HANDOFF_FILE_RE, listHandoffs, writeHandoff } from "@/lib/handoff";
import { HANDOFF_ERROR_STATUS } from "@/lib/handoff-name";
import { HANDOFF_MAX_CHARS } from "@/lib/handoff-limits";
import { whoName } from "@/lib/handoff-draft";

const fail = (e: unknown) => e instanceof HandoffError
  ? Response.json({ error: e.message, code: e.code }, { status: HANDOFF_ERROR_STATUS[e.code] })
  : bad(e instanceof Error ? e.message : String(e), 500);

/** Handoffs in <Room folder>/Shared: this project's first, then newest. Reads only front matter. */
export async function GET(_: Request, { params }: Ctx) {
  const id = (await params).id;
  if (!getState(id)) return bad("not found", 404);
  const dir = handoffDir();
  if (!dir) return json({ roomFolder: false, items: [], cap: HANDOFF_MAX_CHARS });
  try { return json({ roomFolder: true, items: listHandoffs(dir, id), cap: HANDOFF_MAX_CHARS }); } catch (e) { return fail(e); }
}

/**
 * Write a handoff. Only called by the human's Save click. The server rebuilds Decisions and Open tasks
 * from the database and re-checks the cap and the overwrite rule; nothing from the browser is trusted for those.
 * Body: { title, mode: "new" | "update", file? (update only), aiMarkdown, allowOverCap? }
 */
export async function POST(req: Request, { params }: Ctx) {
  const id = (await params).id;
  const s = getState(id);
  if (!s) return bad("not found", 404);
  const b = (await req.json().catch(() => null)) as { title?: unknown; mode?: unknown; file?: unknown; aiMarkdown?: unknown; allowOverCap?: unknown } | null;
  if (!b || typeof b.title !== "string" || typeof b.aiMarkdown !== "string" || (b.mode !== "new" && b.mode !== "update")) return bad("title, mode and aiMarkdown are required");
  if (b.aiMarkdown.length > HANDOFF_MAX_CHARS * 20) return bad("Draft text is far over the size cap; edit it down first.", 413);
  const dir = handoffDir();
  if (!dir) return fail(new HandoffError("no_room_folder", "No Room folder is set. Pick one under Folders first."));
  try {
    const title = b.title.trim();
    let file: string;
    if (b.mode === "update") {
      if (typeof b.file !== "string" || !HANDOFF_FILE_RE.test(b.file)) throw new HandoffError("bad_name", "Pick which handoff to update.");
      file = b.file;
    } else file = handoffFileName(title);
    const meta = { title: title || file, projectId: s.project.id, projectName: s.project.name, savedAt: new Date().toISOString() };
    const built = assembleHandoff(meta, b.aiMarkdown, codeSections(s.decisions, s.tasks, whoName));
    const w = writeHandoff(dir, { file, mode: b.mode, text: built.text, allowOverCap: b.allowOverCap === true });
    return json({ ...w, overflow: built.overflow, replaced: built.replaced });
  } catch (e) { return fail(e); }
}
