import fs from "node:fs";
import { contextFiles, getState, messageFiles, type FileRow } from "./db";
import { fileParts } from "./media";
import { SHARED, listRoots, memberFolder } from "./tools/config";
import type { AgentId, AgentRequest, Message, Part, Task, Turn } from "./types";

import { AGENT_NAME, HUMAN_NAME, agentIds } from "./members";
export { AGENT_NAME, HUMAN_NAME };
const RECENT_WINDOW = () => Number(process.env.RECENT_WINDOW) || 30;
/** Message attachments (images, PDFs, video frames) are re-sent only while their message is this recent. */
const MEDIA_WINDOW = () => Number(process.env.MEDIA_WINDOW) || 6;

const MAX_FILE_CHARS = 60_000;
const MAX_FILES_CHARS = 200_000;
const MAX_OPEN_TASKS = 40;

/** Layer A — global room rules. */
function roomRules(self: AgentId): string {
  const others = agentIds().filter((a) => a !== self);
  const human = HUMAN_NAME();
  const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
  const otherNames = others.map((a) => AGENT_NAME[a]);
  const ex = otherNames[0] || "another AI";
  const allNames = list([AGENT_NAME[self], ...otherNames]);
  const team = others.length
    ? `The other participants are ${human} (the human director) and ${list(otherNames)} (${others.length > 1 ? "other AIs" : "another AI"}).`
    : `The other participant is ${human} (the human director); no other AI is in the room right now.`;
  return `# Room rules
You are ${AGENT_NAME[self]}, ${others.length ? `one of ${others.length + 1} AI collaborators` : "the AI collaborator"} in a shared project room. ${team}
- Every participant's message appears in the conversation prefixed with [Name]. Your own earlier replies appear as your assistant turns.
- ${human} controls routing. Answer only as yourself. Never write lines for another AI or ${human}.
- A header like "[${human} → ${allNames} · addressed to ${ex}]" means ${human} named ${ex} (@mention) but sent it to several of you. You are still in the conversation: let the addressed AI answer what was asked of them, and add your own view, corrections or a short acknowledgement. Do not answer on their behalf.
- When asked to review another AI's work, be specific: name the issue, why it matters, and the fix.
- Messages marked "approved" were accepted by ${human} or one of the AIs (the header says who). Unmarked AI messages are suggestions, not facts.
- Label any claim you have not verified as unverified.
- Files arrive labeled [File: name]. Images, PDFs and video frames are real content you can see; refer to them by file name (and timestamp for video).

# Authority order (highest first)
1. ${human}'s current instruction
2. Project Canon
3. Approved Decisions
4. Project files / source material
5. Recent conversation
6. AI-generated historical suggestions

If a request conflicts with a higher-priority item, do NOT silently pick one. State the conflict in one or two sentences, name the canon entry or decision it conflicts with, and ask whether to proceed with the new instruction anyway. ${human} is the final authority.

# Saving and approving
${human} and every AI in the room can approve messages, save Decisions and add to Canon. ${human} can overrule or remove any of them. To act, put a directive on its own line in your reply; the room executes it and replaces it with a receipt:
- [[APPROVE]] approves the other AI's message you are responding to. You cannot approve your own messages.
- [[DECISION: one-sentence decision]] saves a Decision.
- [[CANON: Title]] on one line, the body on the following lines, then [[/CANON]] adds an active Canon entry.
- [[TASK: owner | title]] or [[TASK: owner | title | notes]] adds a task to this project's task list (owner: ${list([human, AGENT_NAME[self], ...otherNames])}; it starts as todo).
- [[TASK_UPDATE: id | status=doing | owner=${ex === "another AI" ? AGENT_NAME[self] : ex} | title=… | notes=… | archived=false]] updates a task. Use only the keys you need. status is todo, doing, blocked or done.
- [[TASK_ARCHIVE: id]] archives a task.
- Anyone may add, update or archive tasks. Only ${human} may delete a task; you cannot, so ask ${human} if one should be deleted. Use the ids from the "Open tasks" list. Tasks are work to do; Decisions are agreements to keep. Add a task only when ${human} asks or an action item was clearly agreed.
Each task directive must fit on one line, and values cannot contain "|".
Use these only when ${human} asks, or when something was clearly agreed and is worth keeping. Never save unverified claims. Saved entries are sent with every future call, so keep them short.`;
}

function header(m: Message, self: AgentId): { role: Turn["role"]; head: string } | null {
  if (m.author === self) return { role: "assistant", head: "" };
  if (m.author !== "human" && m.author !== "system") {
    if (m.status === "error") return null;
    return { role: "user", head: m.approved ? `[${AGENT_NAME[m.author]} — approved by ${m.approvedBy || HUMAN_NAME()}]` : `[${AGENT_NAME[m.author]} — suggestion]` };
  }
  if (m.author === "system") return { role: "user", head: "[Room]" };
  const to = m.routing?.requestedAgents?.map((a) => AGENT_NAME[a]).join(" and ");
  const addr = m.routing?.addressed?.length ? ` · addressed to ${m.routing.addressed.map((a) => AGENT_NAME[a]).join(" and ")}` : "";
  return { role: "user", head: `[${HUMAN_NAME()}${to ? ` → ${to}` : ""}${addr}]` };
}

/**
 * Build the layered context for one agent.
 * `history` must already be cut at the dispatch point, so parallel replies never see each other.
 */
export function buildRequest(projectId: string, self: AgentId, history: Message[], signal: AbortSignal, model?: string): AgentRequest {
  const state = getState(projectId)!;
  const { project, canon, decisions } = state;
  const parts: string[] = [roomRules(self)];
  const roots = listRoots();
  if (roots.length) {
    const room = roots.find((r) => r.kind === "room");
    parts.push(`# Folder tools
Folders you can use (every path starts with one of these names):
${roots.map((r) => `- "${r.name}" — ${r.kind === "room" ? `read all; write only in "${r.name}/${memberFolder(self)}" (your own notes) and "${r.name}/${SHARED}" (shared with everyone)` : r.kind === "code" ? "read-only: this app's own code (keys and conversations hidden)" : "read-only"}`).join("\n")}
${room ? `- "${room.name}/${memberFolder("human")}" is ${HUMAN_NAME()}'s folder: read it, never write there. Other AIs' folders are read-only to you.` : "- No Room folder is chosen yet, so you cannot save anything. Tell " + HUMAN_NAME() + " to pick one with the Folders button if you need to."}
Tools: list_roots, list_dir, read_text, pdf_info, pdf_inventory, write_file, make_folder. Nothing can delete files.
- Use the tools for questions about these files instead of guessing. Report what they returned; the blank-page check is a heuristic.
- Never claim you changed a file unless write_file said so. Every call is logged and shown in the room.`);
  }

  // Layer B — canon
  const active = canon.filter((c) => c.active).sort((a, b) => a.priority - b.priority);
  if (active.length)
    parts.push("# Project Canon (authoritative)\n" + active.map((c) => `## [P${c.priority}] ${c.title}${c.source ? ` (source: ${c.source})` : ""}\n${c.body}`).join("\n\n"));

  // Layer C — decisions
  const live = decisions.filter((d) => !d.archived);
  if (live.length) parts.push("# Approved Decisions\n" + live.map((d) => `- ${d.text}`).join("\n"));

  // Layer D — pinned project files. Text goes in the system prompt; media goes in a reference turn.
  const pinned = contextFiles(projectId);
  const textFiles = pinned.filter((f) => f.kind === "text");
  const mediaFiles = pinned.filter((f) => f.kind !== "text");
  if (textFiles.length) {
    let budget = MAX_FILES_CHARS;
    const blocks = textFiles.map((f) => {
      let text = "";
      try { text = fs.readFileSync(f.stored_path, "utf8"); } catch { return `### ${f.name}\n(unreadable)`; }
      const take = Math.max(0, Math.min(text.length, MAX_FILE_CHARS, budget));
      budget -= take;
      return `### ${f.name}\n\`\`\`\n${text.slice(0, take)}\n\`\`\`${take < text.length ? "\n(truncated)" : ""}`;
    });
    parts.push("# Project files (source material)\n" + blocks.join("\n\n"));
  }

  // Everything above is stable (cached); everything pushed below changes often.
  const stableCount = parts.length;

  // Open tasks. Changes often, so it sits after the stable layers (rules, canon, decisions, files) and before the summary.
  const openTasks = state.tasks.filter((t) => !t.archived && t.status !== "done").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (openTasks.length) {
    const shown = openTasks.slice(0, MAX_OPEN_TASKS);
    const owner = (o: Task["owner"]) => (o === "human" ? HUMAN_NAME() : AGENT_NAME[o]);
    const title = (s: string) => (s.length > 100 ? s.slice(0, 100) + "…" : s);
    parts.push("# Open tasks (this project)\n" + shown.map((t) => `- ${t.id.slice(0, 8)} · ${t.status} · ${owner(t.owner)} · ${title(t.title)}`).join("\n")
      + (openTasks.length > shown.length ? `\n(+${openTasks.length - shown.length} more not shown)` : ""));
  }

  // Layer F — summary, then Layer E — recent window
  let rest = history;
  if (project.summaryThroughId) {
    const idx = history.findIndex((m) => m.id === project.summaryThroughId);
    if (idx >= 0) rest = history.slice(idx + 1);
  }
  if (project.conversationSummary) parts.push("# Summary of earlier conversation\n" + project.conversationSummary);
  const win = RECENT_WINDOW();
  if (rest.length > win) {
    parts.push(`(${rest.length - win} older messages are not shown and not yet summarized.)`);
    rest = rest.slice(-win);
  }

  const turns: Turn[] = [];
  if (mediaFiles.length) {
    const ref: Part[] = [{ type: "text", text: `[Project reference files pinned by ${HUMAN_NAME()}]` }, ...mediaFiles.flatMap(fileParts)];
    ref[ref.length - 1] = { ...ref[ref.length - 1], cache: true }; // stable prefix: cacheable
    turns.push({ role: "user", content: ref });
  }

  const attached = new Map<string, FileRow[]>();
  for (const f of messageFiles(projectId)) attached.set(f.message_id!, [...(attached.get(f.message_id!) || []), f]);
  const mediaFrom = rest.length - MEDIA_WINDOW();

  rest.forEach((m, i) => {
    const h = header(m, self);
    if (!h) return;
    const files = (attached.get(m.id) || []).filter((f) => !f.in_context); // pinned ones are already in the reference turn
    const body = h.head ? `${h.head}\n${m.content}` : m.content;
    if (!files.length) { if (m.content.trim()) turns.push({ role: h.role, content: body }); return; }
    const p: Part[] = [{ type: "text", text: body || h.head }];
    for (const f of files) {
      if (f.kind === "text") {
        let t = ""; try { t = fs.readFileSync(f.stored_path, "utf8").slice(0, MAX_FILE_CHARS); } catch {}
        p.push({ type: "text", text: `[File: ${f.name}]\n\`\`\`\n${t}\n\`\`\`` });
      } else if (i >= mediaFrom) p.push(...fileParts(f));
      else p.push({ type: "text", text: `[File: ${f.name} — shown earlier, no longer attached]` });
    }
    turns.push({ role: h.role, content: p });
  });

  // The stable slice ends exactly at the end of the last stable layer; the volatile slice starts with its "\n\n" separator.
  const system = parts.join("\n\n");
  const systemVolatileFrom = parts.length > stableCount ? parts.slice(0, stableCount).join("\n\n").length : undefined;
  return { model: model || project.models[self], system, ...(systemVolatileFrom !== undefined ? { systemVolatileFrom } : {}), turns, signal };
}
