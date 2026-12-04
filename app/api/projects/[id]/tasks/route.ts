import { isSeatId } from "@/lib/settings";
import { createTask, getProject } from "@/lib/db";
import { bad, json, type Ctx } from "@/lib/http";
import { TASK_STATUSES, type TaskOwner, type TaskStatus } from "@/lib/types";

/** Human adds a task from the task rail. AIs add tasks with the [[TASK: …]] directive instead. */
export async function POST(req: Request, { params }: Ctx) {
  const id = (await params).id;
  if (!getProject(id)) return bad("not found", 404);
  const body = await req.json().catch(() => null);
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  if (!title) return bad("title required");
  const owner = body.owner ?? "human", status = body.status ?? "todo";
  if (owner !== "human" && !isSeatId(owner)) return bad("owner must be human or one of the AIs");
  if (!TASK_STATUSES.includes(status)) return bad(`status must be one of ${TASK_STATUSES.join(", ")}`);
  if (body.notes !== undefined && typeof body.notes !== "string") return bad("notes must be a string");
  return json(createTask(id, { title, notes: body.notes?.trim() ?? "", owner: owner as TaskOwner, status: status as TaskStatus, createdBy: "human" }));
}
