import { createCanon, createDecision, createTask, getMessage, listTasks, updateMessage, updateTask, type TaskPatch } from "./db";
import { AGENT_NAME, HUMAN_NAME } from "./members";
import { allSeats } from "./settings";
import type { AgentId, Message, Task, TaskOwner, TaskStatus } from "./types";
import { stripCodeDirectives } from "./directive-code";

/**
 * AI save/approve/task actions, written by the model as directive lines in its reply:
 *   [[APPROVE]]                         approve the other AI's message this reply answers
 *   [[DECISION: text]]                  save a Decision
 *   [[CANON: Title]] ...body... [[/CANON]]  add an active Canon entry (body may span lines)
 *   [[TASK: owner | title]]  or  [[TASK: owner | title | notes]]
 *                                       add a todo task (skipped if an open task with the same title exists)
 *   [[TASK_UPDATE: id | key=value | …]] change status, owner, title, notes or archived (true/false); unknown keys ignored
 *   [[TASK_ARCHIVE: id]]                archive a task
 * Task directives are one line each; id is the 8-character prefix shown in the "Open tasks" context layer and
 * resolves only against this project's tasks. Owner: the human's name, an AI's display name, or "human" / an AI's id.
 * At most 10 task actions per reply. There is deliberately NO delete directive: only the human deletes tasks (UI).
 * Directives are stripped from the stored reply and replaced by a short receipt:
 *   *Name saved: …; skipped: …*
 */
const NAME: Record<AgentId, string> = AGENT_NAME;
export const MAX_TASK_ACTIONS = 10;
const STATUSES: TaskStatus[] = ["todo", "doing", "blocked", "done"];
/** One task directive per line. "TASK" must be followed by ":" or by _UPDATE:/_ARCHIVE:, so TASK_DELETE never matches. */
const TASK_RE = /\[\[(TASK(?:_UPDATE|_ARCHIVE)?):\s*([^\]\n]*?)\s*\]\]/g;

export function ownerLabel(o: TaskOwner): string {
  return o === "human" ? HUMAN_NAME() : AGENT_NAME[o];
}
/** Accepts ids ("human", any AI's id) or display names, case-insensitive. Switched-on AIs win a name clash. */
export function parseOwner(raw: string): TaskOwner | null {
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  const seats = [...allSeats()].sort((a, b) => Number(b.enabled) - Number(a.enabled));
  for (const o of ["human", ...seats.map((s) => s.id)] as TaskOwner[]) if (v === o || v === ownerLabel(o).toLowerCase()) return o;
  return null;
}
function parseStatus(raw: string): TaskStatus | null {
  const v = raw.trim().toLowerCase();
  return (STATUSES as string[]).includes(v) ? (v as TaskStatus) : null;
}
/** Resolve an id prefix against this project's tasks only. */
function resolveTask(projectId: string, raw: string): Task | "missing" | "ambiguous" {
  const p = raw.trim().toLowerCase();
  if (!p) return "missing";
  const hits = listTasks(projectId).filter((t) => t.id.toLowerCase().startsWith(p));
  return hits.length === 1 ? hits[0] : hits.length ? "ambiguous" : "missing";
}
const short = (s: string, n = 60) => (s.length > n ? s.slice(0, n) + "…" : s);

export function applyDirectives(projectId: string, self: AgentId, msg: Message, trigger: Message, history: Message[], text: string): string {
  /** Any other AI (not the human, not the Room, not this AI). */
  const isOther = (a: string) => a !== self && a !== "human" && a !== "system";
  const done: string[] = [];
  const skipped: string[] = [];
  let out = stripCodeDirectives(text);

  out = out.replace(/\[\[CANON:\s*([^\]\n]+?)\s*\]\]\s*\n?([\s\S]*?)\[\[\/CANON\]\]/g, (_, title: string, body: string) => {
    const b = body.trim();
    if (b) {
      createCanon(projectId, { title: title.trim(), body: b, priority: 2, source: `saved by ${NAME[self]} (message ${msg.id.slice(0, 8)})`, pinned: true });
      done.push(`Canon “${title.trim()}”`);
    }
    return "";
  });

  out = out.replace(/\[\[DECISION:\s*([\s\S]+?)\s*\]\]/g, (_, t: string) => {
    createDecision(projectId, t.trim(), msg.id);
    done.push(`Decision “${t.trim().slice(0, 80)}”`);
    return "";
  });

  let taskActions = 0, overCap = 0;
  out = out.replace(TASK_RE, (_, kind: string, body: string) => {
    if (taskActions >= MAX_TASK_ACTIONS) { overCap++; return ""; }
    taskActions++;
    const segs = body.split("|");

    if (kind === "TASK") {
      const owner = parseOwner(segs[0] ?? ""), title = (segs[1] ?? "").trim(), notes = segs.slice(2).join("|").trim();
      if (!title) { skipped.push("Task with no title"); return ""; }
      if (!owner) { skipped.push(`Task “${short(title)}”: unknown owner “${(segs[0] ?? "").trim()}”`); return ""; }
      const dup = listTasks(projectId).find((t) => !t.archived && t.title.trim().toLowerCase() === title.toLowerCase());
      if (dup) { skipped.push(`Task “${short(title)}” already exists (${dup.id.slice(0, 8)})`); return ""; }
      createTask(projectId, { title, notes, owner, status: "todo", createdBy: self, sourceMessageId: msg.id });
      done.push(`Task “${short(title)}” → ${ownerLabel(owner)}`);
      return "";
    }

    const idRaw = (segs[0] ?? "").trim();
    const t = resolveTask(projectId, idRaw);
    if (typeof t === "string") { skipped.push(`task ${idRaw || "(no id)"} not found/ambiguous`); return ""; }
    const id8 = t.id.slice(0, 8);

    if (kind === "TASK_ARCHIVE") {
      updateTask(t.id, { archived: true });
      done.push(`Task ${id8} archived`);
      return "";
    }

    // TASK_UPDATE: each segment is key=value, split at the first "=". Unknown keys are ignored.
    const patch: TaskPatch = {}, changes: string[] = [];
    for (const seg of segs.slice(1)) {
      const eq = seg.indexOf("=");
      if (eq < 0) continue;
      const key = seg.slice(0, eq).trim().toLowerCase(), val = seg.slice(eq + 1).trim();
      if (key === "status") {
        const s = parseStatus(val);
        if (s) { patch.status = s; changes.push(s); } else skipped.push(`Task ${id8}: invalid status “${val}”`);
      } else if (key === "owner") {
        const o = parseOwner(val);
        if (o) { patch.owner = o; changes.push(ownerLabel(o)); } else skipped.push(`Task ${id8}: unknown owner “${val}”`);
      } else if (key === "title") {
        if (val) { patch.title = val; changes.push("renamed"); } else skipped.push(`Task ${id8}: empty title`);
      } else if (key === "notes") {
        patch.notes = val; changes.push("notes updated");
      } else if (key === "archived") {
        const v = val.toLowerCase();
        if (v === "true" || v === "false") { patch.archived = v === "true"; changes.push(v === "true" ? "archived" : "restored"); }
        else skipped.push(`Task ${id8}: archived must be true or false`);
      }
    }
    if (!changes.length) { if (!skipped.some((s) => s.startsWith(`Task ${id8}`))) skipped.push(`Task ${id8}: nothing to update`); return ""; }
    updateTask(t.id, patch);
    done.push(`Task ${id8} → ${changes.join(", ")}`);
    return "";
  });
  if (overCap) skipped.push(`${overCap} task action${overCap > 1 ? "s" : ""} over the limit of ${MAX_TASK_ACTIONS} per reply ignored`);

  out = out.replace(/\[\[APPROVE\]\]/g, () => {
    let target = trigger.replyToId ? getMessage(trigger.replyToId) : null;
    if (!target || !isOther(target.author)) target = [...history].reverse().find((m) => isOther(m.author) && m.status === "complete") || null;
    if (target && isOther(target.author)) {
      updateMessage(target.id, { approved: true, approvedBy: NAME[self] });
      done.push(`approved ${NAME[target.author]}’s message (${target.id.slice(0, 8)})`);
    }
    return "";
  });

  out = out.replace(/\n{3,}/g, "\n\n").trim();
  const receipt = [done.length ? `saved: ${done.join("; ")}` : "", skipped.length ? `skipped: ${skipped.join("; ")}` : ""].filter(Boolean).join("; ");
  if (receipt) out += `\n\n---\n*${NAME[self]} ${receipt}.*`;
  return out;
}
