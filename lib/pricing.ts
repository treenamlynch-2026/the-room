import type { Usage } from "./types";

/**
 * List prices in USD per 1M tokens, standard tier. Checked 2026-11-22: platform.claude.com (Opus 5.5, Sonnet 5.5),
 * developers.openai.com (GPT-6.1 Sol, GPT-6 Astra). Checked 2026-12-04: grok.com/dashboard/models (Grok 4.7, 4.20) and
 * Gemini 4 Argon's standard rate from 2026-12-01 (intro pricing ended 2026-11-30).
 * Prices change: edit this table when they do. Unknown models show "no price" instead of a guess.
 */
export type Price = {
  /** Provider id from lib/providers.ts. */
  provider: string;
  input: number;
  output: number;
  cacheRead: number;
  /** Anthropic 5-minute cache write. OpenAI does not report cache writes separately, so it is unused there. */
  cacheWrite: number;
  /** Context window in tokens. */
  window: number;
  /** OpenAI: requests over this many input tokens bill input/cache at 2x and output at 1.5x. */
  longContextOver?: number;
  /** Display name, the provider's own speed rating, and what it's best for in plain words (from the model pages). */
  label: string;
  speed: string;
  bestFor: string;
};

export const PRICES: Record<string, Price> = {
  "claude-sonnet-5-5": { provider: "anthropic", input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, window: 1_000_000,
    label: "Claude Sonnet 5.5", speed: "Fast", bestFor: "Everyday work: chat, writing, code, data. Best mix of speed and smarts." },
  "claude-opus-5-5": { provider: "anthropic", input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, window: 1_000_000,
    label: "Claude Opus 5.5", speed: "Moderate", bestFor: "Long, hard jobs: big code changes, complex systems, long agent work." },
  "gpt-6.1-sol": { provider: "openai", input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, window: 1_050_000, longContextOver: 272_000,
    label: "GPT-6.1 Sol", speed: "Fast", bestFor: "Hard coding and professional work, for much less than Astra." },
  "gpt-6-astra": { provider: "openai", input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5, window: 1_050_000, longContextOver: 272_000,
    label: "GPT-6 Astra", speed: "Fast", bestFor: "The hardest jobs: deep reasoning, research, big documents. Costs 5× Sol." },
  "grok-4.7": { provider: "xai", input: 2, output: 6, cacheRead: 0.5, cacheWrite: 2, window: 500_000,
    label: "Grok 4.7", speed: "Not listed", bestFor: "xAI's flagship: long agent jobs, coding and real-world knowledge work." },
  "grok-4.20": { provider: "xai", input: 1.25, output: 2.5, cacheRead: 0.2, cacheWrite: 1.25, window: 1_000_000,
    label: "Grok 4.20", speed: "Fast", bestFor: "Cheaper Grok with twice the memory: good for long chats and tool use." },
  "gemini-4-argon": { provider: "gemini", input: 4, output: 20, cacheRead: 0.2, cacheWrite: 4, window: 1_048_576,
    label: "Gemini 4 Argon", speed: "Not listed", bestFor: "Google's flagship reasoning model: hard code, long agent work, big documents." },
};

/** Cost of a "typical" Room reply on a model: reads 30K tokens (nothing cached), writes 1K. For comparing models. */
export const TYPICAL = { read: 30_000, write: 1_000 } as const;
export const typicalCost = (p: Price) => (TYPICAL.read * p.input + TYPICAL.write * p.output) / 1e6;

const KEYS = Object.keys(PRICES).sort((a, b) => b.length - a.length);

/** Price for a model id. Matches dated snapshots too (e.g. "gpt-6.1-sol-2026-09-29"). Mock replies cost nothing. */
export function priceFor(model: string | null | undefined): Price | null {
  if (!model || /\(mock\)$/.test(model)) return null;
  const m = model.toLowerCase();
  const k = KEYS.find((key) => m === key || m.startsWith(key + "-"));
  return k ? PRICES[k] : null;
}

export const isMock = (model: string | null | undefined) => !!model && /\(mock\)$/.test(model);

/**
 * Cost of one reply in USD, or null when the model has no price.
 * `estimate` is true for replies saved before cache detail was recorded: all their input is priced as uncached (an over-count).
 */
export function replyCost(model: string | null | undefined, u: Usage | null | undefined): { usd: number; estimate: boolean } | null {
  if (!u) return null;
  if (isMock(model)) return { usd: 0, estimate: false };
  const p = priceFor(model);
  if (!p) return null;
  const estimate = u.cacheReadTokens === undefined;
  const read = u.cacheReadTokens ?? 0, write = p.provider === "anthropic" ? u.cacheWriteTokens ?? 0 : 0;
  const plain = Math.max(0, u.inputTokens - read - write);
  const long = !!p.longContextOver && (u.contextTokens ?? 0) > p.longContextOver;
  const inX = long ? 2 : 1, outX = long ? 1.5 : 1;
  const usd = (plain * p.input * inX + read * p.cacheRead * inX + write * p.cacheWrite + u.outputTokens * p.output * outX) / 1e6;
  return { usd, estimate };
}

/** How full the model's context window was on a reply (0..1), or null if unknown. Older replies fall back to total input. */
export function contextFill(model: string | null | undefined, u: Usage | null | undefined): { tokens: number; window: number; fill: number } | null {
  if (!u) return null;
  const p = priceFor(model);
  const window = p?.window ?? 1_000_000;
  const tokens = u.contextTokens ?? u.inputTokens;
  return { tokens, window, fill: Math.min(1, tokens / window) };
}

/** Gauge zones, plain words for new users. */
export const FILL_ZONES = { yellow: 0.25, red: 0.6 } as const; // 25% ≈ OpenAI's 272K long-context price step
export const COST_ZONES = { yellow: 0.05, red: 0.2, max: 0.5 } as const; // USD per reply

export type Zone = "green" | "yellow" | "red";
export const zoneOf = (v: number, z: { yellow: number; red: number }): Zone => (v >= z.red ? "red" : v >= z.yellow ? "yellow" : "green");

export function fmtUsd(n: number): string {
  if (n === 0) return "$0.00";
  if (n < 0.01) return "<$0.01";
  return n < 100 ? `$${n.toFixed(2)}` : `$${Math.round(n).toLocaleString()}`;
}

export function fmtTokens(n: number): string {
  return n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n);
}
