import { getState } from "@/lib/db";
import { bad, json, type Ctx } from "@/lib/http";
import { assembleHandoff, codeSections, sizeCheck } from "@/lib/handoff";
import { HANDOFF_MAX_CHARS } from "@/lib/handoff-limits";
import { whoName } from "@/lib/handoff-draft";

/** No AI, writes nothing: rebuild the full handoff from edited text so the size and overflow shown are exact. Body: { title, aiMarkdown } */
export async function POST(req: Request, { params }: Ctx) {
  const id = (await params).id;
  const s = getState(id);
  if (!s) return bad("not found", 404);
  const b = (await req.json().catch(() => null)) as { title?: unknown; aiMarkdown?: unknown } | null;
  if (!b || typeof b.aiMarkdown !== "string") return bad("aiMarkdown is required");
  if (b.aiMarkdown.length > HANDOFF_MAX_CHARS * 20) return bad("Draft text is far over the size cap; edit it down first.", 413);
  const title = typeof b.title === "string" && b.title.trim() ? b.title.trim() : s.project.name;
  const p = assembleHandoff({ title, projectId: s.project.id, projectName: s.project.name, savedAt: new Date().toISOString() }, b.aiMarkdown, codeSections(s.decisions, s.tasks, whoName));
  return json({ preview: p.text, size: sizeCheck(p.text), overflow: p.overflow, replaced: p.replaced });
}
