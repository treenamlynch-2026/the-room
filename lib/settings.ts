import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./db-path";
import { PROVIDERS } from "./providers";

/**
 * Room settings the owner changes in Options (stored in data/room.settings.json, kept out of git):
 *  - seats: which AIs sit in the room, each with a provider, a display name and default models
 *  - limits: spending/size limits per reply and per Room session
 * Secrets never live here: API keys stay in .env.local.
 */

export type Tone = "gpt" | "cl" | "gk" | "gm" | "lm" | "rs";
export const TONES: Tone[] = ["cl", "gpt", "gk", "gm", "lm", "rs"];

export type Seat = {
  /** Internal id: stored on every message this AI writes. Never change it once used. */
  id: string;
  /** Display name, e.g. "Iris". */
  name: string;
  provider: string;
  /** Default everyday and Deep models (each project can override them in the Agents tab). */
  model: string;
  deepModel: string;
  tone: Tone;
  enabled: boolean;
};

export type Limits = {
  /** Per reply. null = no limit. Token and dollar limits both apply; the stricter one wins. */
  perReply: { inTokens: number | null; outTokens: number | null; inUsd: number | null; outUsd: number | null };
  /** Total spend for the current Room session (since `startedAt`, all projects). null = no limit. */
  session: { usd: number | null; startedAt: string };
};

export type RoomSettings = { seats: Seat[]; limits: Limits };

const FILE = () => path.join(DATA_DIR, "room.settings.json");
export const SEAT_ID_RE = /^[a-z][a-z0-9-]{1,23}$/;
const RESERVED = new Set(["human", "system", "both", "all"]);

/** Built-in seats. Fresh installs start with Claude and ChatGPT on, as before; the rest are one click away. */
export function defaultSeats(): Seat[] {
  const e = process.env;
  return [
    { id: "claude", name: e.ANTHROPIC_AGENT_NAME || "Claude", provider: "anthropic", model: e.ANTHROPIC_MODEL || "claude-sonnet-5-5", deepModel: e.ANTHROPIC_DEEP_MODEL || "claude-opus-5-5", tone: "cl", enabled: true },
    { id: "chatgpt", name: e.OPENAI_AGENT_NAME || "GPT", provider: "openai", model: e.OPENAI_MODEL || "gpt-6.1-sol", deepModel: e.OPENAI_DEEP_MODEL || "gpt-6-astra", tone: "gpt", enabled: true },
    { id: "grok", name: e.XAI_AGENT_NAME || "Grok", provider: "xai", model: e.XAI_MODEL || "grok-4.7", deepModel: e.XAI_DEEP_MODEL || "grok-4.7", tone: "gk", enabled: false },
    { id: "gemini", name: e.GEMINI_AGENT_NAME || "Gemini", provider: "gemini", model: e.GEMINI_MODEL || "gemini-4-argon", deepModel: e.GEMINI_DEEP_MODEL || "gemini-4-argon", tone: "gm", enabled: false },
  ];
}

const g = globalThis as unknown as { __roomSettings?: { mtime: number; val: RoomSettings } };

/** Settings as saved, merged over the defaults. Re-read when the file changes (cached by mtime). */
export function getSettings(): RoomSettings {
  let mtime = -1;
  try { mtime = fs.statSync(FILE()).mtimeMs; } catch {}
  if (g.__roomSettings && g.__roomSettings.mtime === mtime) return g.__roomSettings.val;
  let raw: Partial<RoomSettings> = {};
  if (mtime >= 0) { try { raw = JSON.parse(fs.readFileSync(FILE(), "utf8")); } catch (e) { console.error("[room] room.settings.json unreadable, using defaults:", e); } }
  const val = normalize(raw);
  g.__roomSettings = { mtime, val };
  return val;
}

export function defaultLimits(): Limits {
  return { perReply: { inTokens: null, outTokens: null, inUsd: null, outUsd: null }, session: { usd: null, startedAt: new Date(0).toISOString() } };
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** Validate and fill in anything missing. Throws on input that can't be saved. */
export function normalize(raw: Partial<RoomSettings>, strict = false): RoomSettings {
  const defs = defaultSeats();
  const seen = new Set<string>();
  const seats: Seat[] = [];
  const fail = (m: string) => { if (strict) throw new Error(m); };
  for (const s of Array.isArray(raw.seats) ? raw.seats : []) {
    if (!s || typeof s !== "object") continue;
    const id = String(s.id || "").trim().toLowerCase();
    if (!SEAT_ID_RE.test(id) || RESERVED.has(id)) { fail(`Seat id "${s.id}" must be 2-24 lowercase letters, digits or dashes, starting with a letter.`); continue; }
    if (seen.has(id)) { fail(`Two seats use the id "${id}".`); continue; }
    if (!PROVIDERS[s.provider]) { fail(`Seat "${id}": unknown provider "${s.provider}".`); continue; }
    const base = defs.find((d) => d.id === id);
    const name = String(s.name ?? base?.name ?? id).trim().slice(0, 40) || id;
    seats.push({
      id, name, provider: s.provider,
      model: String(s.model || base?.model || "").trim(),
      deepModel: String(s.deepModel || s.model || base?.deepModel || "").trim(),
      tone: (TONES as string[]).includes(s.tone) ? s.tone : base?.tone ?? TONES[seats.length % TONES.length],
      enabled: s.enabled !== false,
    });
    seen.add(id);
  }
  // Built-in seats are always listed (switched off if the file doesn't mention them), so old messages keep a name.
  for (const d of defs) if (!seen.has(d.id)) seats.push(raw.seats ? { ...d, enabled: false } : d);
  for (const s of seats) if (!s.model) fail(`Seat "${s.name}" needs a model.`);
  if (!seats.some((s) => s.enabled)) { fail("Turn on at least one AI."); if (seats[0]) seats[0].enabled = true; }
  const names = seats.filter((s) => s.enabled).map((s) => s.name.toLowerCase());
  if (new Set(names).size !== names.length) fail("Two AIs that are on have the same name; @mentions need different names.");

  const l = (raw.limits || {}) as Partial<Limits>;
  const pr = (l.perReply || {}) as Partial<Limits["perReply"]>;
  const startedAt = typeof l.session?.startedAt === "string" && !isNaN(Date.parse(l.session.startedAt)) ? l.session.startedAt : defaultLimits().session.startedAt;
  return {
    seats,
    limits: {
      perReply: { inTokens: num(pr.inTokens), outTokens: num(pr.outTokens), inUsd: num(pr.inUsd), outUsd: num(pr.outUsd) },
      session: { usd: num(l.session?.usd), startedAt },
    },
  };
}

export function saveSettings(next: Partial<RoomSettings>): RoomSettings {
  const cur = getSettings();
  const val = normalize({ seats: next.seats ?? cur.seats, limits: next.limits ?? cur.limits }, true);
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  const tmp = FILE() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(val, null, 2));
  fs.renameSync(tmp, FILE());
  g.__roomSettings = undefined;
  return getSettings();
}

/** Every seat, on or off (old messages from a switched-off AI still need its name). */
export const allSeats = () => getSettings().seats;
/** AIs currently in the room. */
export const activeSeats = () => getSettings().seats.filter((s) => s.enabled);
export const seatById = (id: string) => getSettings().seats.find((s) => s.id === id) ?? null;
export const isSeatId = (a: unknown): a is string => typeof a === "string" && !!seatById(a);
export const isActiveSeat = (a: unknown): a is string => typeof a === "string" && !!activeSeats().find((s) => s.id === a);
/** The AI that does housekeeping (summaries, handoff drafts): Claude when it's on, else the first AI that is on. */
export const helperSeat = () => { const a = activeSeats(); return (a.find((s) => s.id === "claude") ?? a[0]).id; };
