import { deleteDecision, setDecisionArchived, updateDecision } from "@/lib/db";
import { bad, json, type Ctx } from "@/lib/http";

/** Partial patch: { text } edits, { archived } archives or restores. Either or both. */
export async function PATCH(req: Request, { params }: Ctx) {
  const id = (await params).id;
  const body = await req.json().catch(() => null);
  const hasText = typeof body?.text === "string", hasArchived = typeof body?.archived === "boolean";
  if (!hasText && !hasArchived) return bad("text (string) or archived (boolean) required");
  if (hasText) updateDecision(id, body.text);
  if (hasArchived) setDecisionArchived(id, body.archived);
  return json({ ok: true });
}
export async function DELETE(_: Request, { params }: Ctx) {
  deleteDecision((await params).id);
  return json({ ok: true });
}
