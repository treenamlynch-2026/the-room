import { usageRows } from "./db";
import { replyCost } from "./pricing";
import type { AgentId } from "./types";

export type UsageRange = "today" | "month" | "all";
export const RANGES: UsageRange[] = ["today", "month", "all"];

export type UsageTotal = {
  range: UsageRange;
  since: string | null;
  usd: number;
  byAgent: Record<AgentId, number>;
  replies: number;
  /** Replies whose model has no price in lib/pricing.ts (not counted in usd). */
  unpriced: number;
  /** Replies saved before cache detail was recorded: priced as if nothing was cached (a slight over-count). */
  estimated: number;
};

/** Start of the range in this machine's local time (the Room runs on the director's PC), as an ISO string. */
export function rangeStart(range: UsageRange, now = new Date()): string | null {
  if (range === "all") return null;
  const d = range === "today" ? new Date(now.getFullYear(), now.getMonth(), now.getDate()) : new Date(now.getFullYear(), now.getMonth(), 1);
  return d.toISOString();
}

/** Estimated spend across ALL projects for a range. List prices, AI replies only. */
export function usageTotal(range: UsageRange, now = new Date()): UsageTotal {
  const since = rangeStart(range, now);
  const out: UsageTotal = { range, since, usd: 0, byAgent: {}, replies: 0, unpriced: 0, estimated: 0 };
  for (const r of usageRows(since)) {
    out.replies++;
    const c = replyCost(r.model, r.usage);
    if (!c) { out.unpriced++; continue; }
    out.usd += c.usd;
    out.byAgent[r.author as AgentId] = (out.byAgent[r.author as AgentId] ?? 0) + c.usd;
    if (c.estimate) out.estimated++;
  }
  return out;
}
