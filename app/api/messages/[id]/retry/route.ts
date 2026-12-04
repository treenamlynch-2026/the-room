import { getMessage } from "@/lib/db";
import { bad, type Ctx } from "@/lib/http";
import { runAgents, running } from "@/lib/run";
import { isActiveSeat, isSeatId, seatById } from "@/lib/settings";

export async function POST(_: Request, { params }: Ctx) {
  const msg = getMessage((await params).id);
  if (!msg || !isSeatId(msg.author)) return bad("not an AI message");
  if (!isActiveSeat(msg.author)) return bad(`${seatById(msg.author)?.name ?? msg.author} is switched off. Turn them back on in Options › AIs to retry.`);
  if (running.has(msg.id)) return bad("still running", 409);
  const trigger = msg.replyToId ? getMessage(msg.replyToId) : null;
  if (!trigger) return bad("original prompt not found");
  return runAgents(msg.projectId, trigger, [{ agent: msg.author, messageId: msg.id }], msg.routing?.mode || "single", [], !!msg.routing?.deep);
}
