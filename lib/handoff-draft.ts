import { AGENT_NAME, HUMAN_NAME } from "./members";
import { DRAFT_INPUT_MAX_CHARS, HANDOFF_AI_TARGET_CHARS, SECTION_LINE_CAPS } from "./handoff-limits";
import { SECTIONS, stripFrontMatter } from "./handoff";
import type { ProjectState } from "./types";

/** Display name for a message author or task owner. */
export const whoName = (a: string) => (a === "human" ? HUMAN_NAME() : a === "system" ? "Room" : AGENT_NAME[a as "claude"] || a);

const AI_HEADINGS = SECTIONS.filter((s) => s.by === "ai").map((s) => s.heading);

/** The one instruction the draft call gets. The AI writes only the AI sections; code adds Decisions and Open tasks. */
export function draftSystem(shorten: boolean): string {
  return [
    "You write a handoff note so a later chat can pick up exactly where this one stopped.",
    "Cover ONLY this chat and the topics discussed in it. Do NOT include anything about the chat app itself:",
    "no participant roles, app setup, standing instructions, room rules, or unrelated projects.",
    `Write ONLY these sections, in this order, each as a "## " heading: ${AI_HEADINGS.join(", ")}.`,
    "Do NOT write Decisions or Open tasks sections: they are added from the database.",
    `Open questions: at most ${SECTION_LINE_CAPS.openQuestions} bullets. Ruled out: at most ${SECTION_LINE_CAPS.ruledOut} bullets. One line per bullet.`,
    "Settled specifics = exact values agreed (names, numbers, settings, file names). Files referenced = file names/paths mentioned in this chat.",
    "Mark anything an AI suggested that the human never approved as (suggestion).",
    "If a section has nothing, write \"- (none)\".",
    `Aim for about ${HANDOFF_AI_TARGET_CHARS} characters in total.${shorten ? " This is a SHORTER rewrite of the draft below: keep every fact that matters, cut wording, aim well under the target." : ""}`,
    "Return the markdown only, no preamble.",
  ].join("\n");
}

/** Summary + the recent window, plus the current handoff when updating. Sized, never cut: over the cap is reported. */
export function draftInput(s: ProjectState, opts: { currentHandoff?: string | null; shortenOf?: string | null; recent?: number }) {
  const keep = opts.recent ?? (Number(process.env.RECENT_WINDOW) || 30);
  const recent = s.messages.filter((m) => m.content.trim() && m.author !== "system").slice(-keep);
  const transcript = recent.map((m) => `[${whoName(m.author)}${m.approved ? ", approved" : ""}] ${m.content}`).join("\n\n");
  const parts = [
    `Chat name: ${s.project.name}`,
    `Earlier summary:\n${s.project.conversationSummary?.trim() || "(none)"}`,
    `Recent messages (last ${recent.length}):\n${transcript || "(none)"}`,
  ];
  if (opts.currentHandoff) parts.push(`Current saved handoff (update it; keep what is still true, change what moved on):\n${stripFrontMatter(opts.currentHandoff)}`);
  if (opts.shortenOf) parts.push(`Draft to shorten:\n${opts.shortenOf}`);
  const text = parts.join("\n\n---\n\n");
  const chars = [...text].length;
  return { text, chars, cap: DRAFT_INPUT_MAX_CHARS, over: Math.max(0, chars - DRAFT_INPUT_MAX_CHARS), messages: recent.length };
}
