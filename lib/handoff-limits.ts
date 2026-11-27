/**
 * Every handoff limit lives here, in one place. Set from measured sizes (Step 0), not guesses.
 * Nothing is ever cut to fit one of these: going over is shown to the human, who decides.
 */

/** Hard cap for a whole handoff file (front matter + all sections), in characters. */
export const HANDOFF_MAX_CHARS = 8_000;
/** What the AI is told to aim for in the sections it writes. */
export const HANDOFF_AI_TARGET_CHARS = 4_000;

/** One line each. Over a cap = shown to the human as overflow, never dropped. */
export const SECTION_LINE_CAPS = {
  decisions: 10,
  tasks: 10,
  ruledOut: 8,
  openQuestions: 5,
} as const;

/** Handoffs shown in the startup picker before "show all". */
export const PICKER_SHOWN = 20;

/** Most handoff text sent to the AIs each turn. Bigger = banner, the human picks a smaller file or confirms. */
export const HANDOFF_CONTEXT_MAX_CHARS = 8_000;

/** Most recent-conversation text sent to the one draft call. Over = shown, the human decides. */
export const DRAFT_INPUT_MAX_CHARS = 60_000;

/** Export zip size above which a warning is shown (download still allowed). */
export const EXPORT_WARN_BYTES = 50 * 1024 * 1024;

/** Longest slug allowed in a handoff file name. */
export const HANDOFF_SLUG_MAX = 60;

/** Bytes read from the top of each file to find its front matter (the picker never reads whole files). */
export const FRONT_MATTER_READ_BYTES = 2_048;
