import { usageRows } from "./db";
import { fmtTokens, fmtUsd, priceFor, replyCost } from "./pricing";
import { getSettings } from "./settings";
import type { AgentRequest } from "./types";

/**
 * Spending and size limits from Options (lib/settings.ts → limits). Enforced on the server for every AI reply:
 *  - per reply: tokens read (input) and written (output), in tokens and/or dollars; the stricter one wins
 *  - per Room session: total dollars since the session started (Options › Start a new session)
 * Dollars are turned into tokens at the reply's model price. Models with no price on file only get the token limits.
 */

/** Spend since the current Room session started, all projects, at list prices. */
export function sessionSpend(): { usd: number; replies: number; since: string } {
  const since = getSettings().limits.session.startedAt;
  let usd = 0, replies = 0;
  for (const r of usageRows(since)) { const c = replyCost(r.model, r.usage); if (c) usd += c.usd; replies++; }
  return { usd, replies, since };
}

/** Rough token count of a request before it is sent (≈4 characters per token; images ≈1,600; PDFs by size). */
export function estimateInputTokens(req: Pick<AgentRequest, "system" | "turns">): number {
  let chars = req.system.length, extra = 0;
  for (const t of req.turns) {
    if (typeof t.content === "string") { chars += t.content.length; continue; }
    for (const p of t.content) {
      if (p.type === "text") chars += p.text.length;
      else if (p.type === "image") extra += 1600;
      else extra += Math.ceil((p.data.length * 0.75) / 2000) * 600; // ≈600 tokens per 2 KB of PDF
    }
  }
  return Math.ceil(chars / 4) + extra;
}

/** "about $0.12", or "under $0.01" for tiny amounts. */
const about = (usd: number) => { const f = fmtUsd(usd); return f.startsWith("<") ? "under $0.01" : `about ${f}`; };

export type ReplyLimits = { block?: string; maxInputTokens?: number; maxOutputTokens?: number };

const minDef = (...xs: (number | undefined)[]) => { const v = xs.filter((x): x is number => x !== undefined && Number.isFinite(x)); return v.length ? Math.floor(Math.min(...v)) : undefined; };

/**
 * Limits for one reply on `model`, given its estimated input. `block` = don't send it (and why, in plain words).
 * `share` = how many AIs answer this message at once: they split what is left of the session budget.
 */
export function replyLimits(model: string, estIn: number, spentNow = sessionSpend().usd, share = 1): ReplyLimits {
  const { perReply, session } = getSettings().limits;
  const p = priceFor(model);
  const maxIn = minDef(perReply.inTokens ?? undefined, p && perReply.inUsd ? (perReply.inUsd / p.input) * 1e6 : undefined);
  let maxOut = minDef(perReply.outTokens ?? undefined, p && perReply.outUsd ? (perReply.outUsd / p.output) * 1e6 : undefined);
  const fix = "Raise it in Options › Limits, or click “Summarize older messages” to make the chat shorter.";
  if (maxIn !== undefined && estIn > maxIn)
    return { block: `Not sent: this reply would read about ${fmtTokens(estIn)} tokens${p ? ` (${about((estIn * p.input) / 1e6)})` : ""}, over your per-reply input limit of ${fmtTokens(maxIn)}. ${fix}` };
  if (session.usd) {
    const leftAll = session.usd - spentNow, left = leftAll / Math.max(1, share);
    if (leftAll <= 0) return { block: `Not sent: this Room session has spent ${fmtUsd(spentNow)} of its ${fmtUsd(session.usd)} limit. Start a new session or raise the limit in Options › Limits.` };
    if (p) {
      const inCost = (estIn * p.input) / 1e6;
      if (inCost >= left) return { block: `Not sent: reading this chat costs ${about(inCost)}, more than the ${fmtUsd(left)} left for it in this Room session's ${fmtUsd(session.usd)} limit.` };
      maxOut = minDef(maxOut, ((left - inCost) / p.output) * 1e6);
    }
  }
  if (maxOut !== undefined && maxOut < 16) return { block: "Not sent: the output limit is too small for any reply. Raise it in Options › Limits." };
  return { maxInputTokens: maxIn, maxOutputTokens: maxOut };
}
