import { complete } from "@/lib/agents/adapters";
import { helperSeat } from "@/lib/settings";
import { getState } from "@/lib/db";
import { bad, json, type Ctx } from "@/lib/http";
import { assembleHandoff, codeSections, handoffDir, HandoffError, HANDOFF_FILE_RE, readHandoff, sizeCheck } from "@/lib/handoff";
import { HANDOFF_ERROR_STATUS } from "@/lib/handoff-name";
import { draftInput, draftSystem, whoName } from "@/lib/handoff-draft";

/**
 * ONE Claude call that drafts the AI-written handoff sections. Writes nothing.
 * Body: { title?, updateFile? (existing handoff to update), shortenOf? (one "shorten this" retry, human click only), allowLargeInput? }
 * Input over DRAFT_INPUT_MAX_CHARS is not cut: the call is refused with the sizes until the human allows it.
 */
export async function POST(req: Request, { params }: Ctx) {
  const id = (await params).id;
  const s = getState(id);
  if (!s) return bad("not found", 404);
  const b = ((await req.json().catch(() => null)) || {}) as { title?: unknown; updateFile?: unknown; shortenOf?: unknown; allowLargeInput?: unknown };
  const dir = handoffDir();
  if (!dir) return Response.json({ error: "No Room folder is set. Pick one under Folders first.", code: "no_room_folder" }, { status: 409 });

  let current: string | null = null;
  if (b.updateFile != null) {
    if (typeof b.updateFile !== "string" || !HANDOFF_FILE_RE.test(b.updateFile)) return bad("Not a handoff file name.");
    try { current = readHandoff(dir, b.updateFile); }
    catch (e) { return e instanceof HandoffError ? Response.json({ error: e.message, code: e.code }, { status: HANDOFF_ERROR_STATUS[e.code] }) : bad(String(e), 500); }
  }
  const shortenOf = typeof b.shortenOf === "string" && b.shortenOf.trim() ? b.shortenOf : null;
  const input = draftInput(s, { currentHandoff: current, shortenOf });
  if (input.over > 0 && b.allowLargeInput !== true)
    return Response.json({ error: `Draft input is ${input.chars} characters; the cap is ${input.cap} (${input.over} over).`, code: "input_over_cap", input }, { status: 413 });

  try {
    const aiMarkdown = (await complete(helperSeat(), {
      model: s.project.models[helperSeat()],
      system: draftSystem(!!shortenOf),
      turns: [{ role: "user", content: input.text }],
      signal: AbortSignal.timeout(120_000),
    })).trim();
    const title = typeof b.title === "string" && b.title.trim() ? b.title.trim() : s.project.name;
    const preview = assembleHandoff({ title, projectId: s.project.id, projectName: s.project.name, savedAt: new Date().toISOString() }, aiMarkdown, codeSections(s.decisions, s.tasks, whoName));
    return json({ aiMarkdown, preview: preview.text, size: sizeCheck(preview.text), overflow: preview.overflow, replaced: preview.replaced, input: { chars: input.chars, cap: input.cap, messages: input.messages } });
  } catch (e) {
    return bad(e instanceof Error ? e.message : String(e), 502);
  }
}
