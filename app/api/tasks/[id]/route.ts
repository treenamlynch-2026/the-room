import { isSeatId } from "@/lib/settings";
import { deleteTask, getTask, updateTask, type TaskPatch } from "@/lib/db";
import { bad, json, type Ctx } from "@/lib/http";
import { TASK_STATUSES, type TaskOwner, type TaskStatus } from "@/lib/types";

/** Partial patch: any of title, notes, owner, status, archived. */
export async function PATCH(req: Request, { params }: Ctx) {
  const id = (await params).id;
  if (!getTask(id)) return bad("not found", 404);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return bad("JSON object required");
  const patch: TaskPatch = {};
  if (body.title !== undefined) {
    if (typeof body.title !== "string" || !body.title.trim()) return bad("title must be a non-empty string");
    patch.title = body.title.trim();
  }
  if (body.notes !== undefined) {
    if (typeof body.notes !== "string") return bad("notes must be a string");
    patch.notes = body.notes.trim();
  }
  if (body.owner !== undefined) {
    if (body.owner !== "human" && !isSeatId(body.owner)) return bad("owner must be human or one of the AIs");
    patch.owner = body.owner as TaskOwner;
  }
  if (body.status !== undefined) {
    if (!TASK_STATUSES.includes(body.status)) return bad(`status must be one of ${TASK_STATUSES.join(", ")}`);
    patch.status = body.status as TaskStatus;
  }
  if (body.archived !== undefined) {
    if (typeof body.archived !== "boolean") return bad("archived must be a boolean");
    patch.archived = body.archived;
  }
  if (!Object.keys(patch).length) return bad("nothing to update");
  updateTask(id, patch);
  return json(getTask(id));
}

/** Human-only. The UI's Delete button (with a confirm prompt) is the only caller; there is no AI delete directive. */
export async function DELETE(_: Request, { params }: Ctx) {
  deleteTask((await params).id);
  return json({ ok: true });
}
