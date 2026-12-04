import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import { providerFor } from "./providers";
import { activeSeats } from "./settings";

/**
 * API keys and provider clients.
 *
 * Root cause of the "both drop, Retry fails, must reset the key" bug:
 * - Keys were read once from process.env at server start. Next.js never lets .env.local override a variable that
 *   already exists in the OS environment, and both keys are ALSO set as Windows user environment variables. So an
 *   edited/rotated key in .env.local was silently ignored (a 401 with an old OpenAI key is in the message history),
 *   and nothing short of a full restart picked up a change.
 * - Fix: .env.local is re-read on every call (cached by mtime) and wins over the OS environment; clients are rebuilt
 *   whenever the key changes, and resetClients() forces a rebuild (used by Retry and the header Reset button).
 */
const ENV_FILE = path.join(process.cwd(), ".env.local");
let fileCache: { mtime: number; vals: Record<string, string> } | null = null;

function fileVals(): Record<string, string> {
  try {
    const st = fs.statSync(ENV_FILE);
    if (!fileCache || fileCache.mtime !== st.mtimeMs) {
      const vals: Record<string, string> = {};
      for (const line of fs.readFileSync(ENV_FILE, "utf8").split(/\r?\n/)) {
        const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (!m) continue;
        let v = m[2];
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
        else v = v.replace(/\s+#.*$/, "");
        vals[m[1]] = v;
      }
      fileCache = { mtime: st.mtimeMs, vals };
    }
    return fileCache.vals;
  } catch {
    return {};
  }
}

/** Name of an environment variable holding an API key, e.g. "ANTHROPIC_API_KEY" (see lib/providers.ts). */
export type KeyName = string;
export function apiKey(name: KeyName): string | undefined {
  return fileVals()[name] || process.env[name] || undefined;
}
/** Safe description of a key for logs and the health endpoint: never the key itself. */
export function keyInfo(name: KeyName) {
  const f = fileVals()[name], e = process.env[name];
  const k = f || e;
  return {
    set: !!k,
    source: f ? ".env.local" : e ? "OS environment" : "missing",
    tail: null, // No credential characters in diagnostics.
    shadowed: !!(f && e && f !== e), // OS env var differs from .env.local (the .env.local value is used)
  };
}

const MAX_RETRIES = 3; // SDK-level retries for connection errors, 408/409/429/5xx
const TIMEOUT_MS = 10 * 60_000;
type Cached = { key: string; client: OpenAI | Anthropic };
const g = globalThis as unknown as { __roomClients?: { byProvider: Map<string, Cached>; gen: number } };
const clients = (g.__roomClients ??= { byProvider: new Map(), gen: 0 });
if (!clients.byProvider) clients.byProvider = new Map();

function cached<T extends OpenAI | Anthropic>(providerId: string, make: (key: string) => T): T | null {
  const p = providerFor(providerId);
  if (!p) return null;
  const k = apiKey(p.keyEnv);
  if (!k) return null;
  const c = clients.byProvider.get(providerId);
  if (c && c.key === k) return c.client as T;
  const client = make(k);
  clients.byProvider.set(providerId, { key: k, client });
  return client;
}
/** OpenAI SDK client for any provider that speaks the OpenAI API (OpenAI itself, xAI, Gemini, …). */
export function openaiCompatClient(providerId: string): OpenAI | null {
  const p = providerFor(providerId);
  return cached(providerId, (k) => new OpenAI({ apiKey: k, maxRetries: MAX_RETRIES, timeout: TIMEOUT_MS, ...(p?.baseURL ? { baseURL: p.baseURL } : {}) }));
}
export const openaiClient = () => openaiCompatClient("openai");
export function anthropicClient(): Anthropic | null {
  return cached("anthropic", (k) => new Anthropic({ apiKey: k, maxRetries: MAX_RETRIES, timeout: TIMEOUT_MS }));
}
/** Drop cached clients and the .env.local cache so the next call re-reads keys and opens fresh connections. */
export function resetClients() {
  clients.byProvider.clear();
  clients.gen++;
  fileCache = null;
}

export type ProbeResult = { ok: boolean; error?: string; ms: number };
/** Cheap, free connectivity + auth check (lists models) for each AI that is on. Keyed by seat id. */
export async function probe(): Promise<Record<string, ProbeResult>> {
  const run = async (fn: () => Promise<unknown>) => {
    const t = Date.now();
    try {
      await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error("timed out after 10s")), 10_000))]);
      return { ok: true, ms: Date.now() - t };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), ms: Date.now() - t };
    }
  };
  const byProvider = new Map<string, Promise<ProbeResult>>();
  const check = (providerId: string) => {
    const p = providerFor(providerId);
    if (!p) return Promise.resolve({ ok: false, error: `unknown provider ${providerId}`, ms: 0 });
    if (!byProvider.has(providerId)) byProvider.set(providerId, run(async () => {
      if (p.kind === "anthropic") { const c = anthropicClient(); if (!c) throw new Error(`${p.keyEnv} is not set in .env.local`); await c.models.list({ limit: 1 }); }
      else { const c = openaiCompatClient(providerId); if (!c) throw new Error(`${p.keyEnv} is not set in .env.local`); await c.models.list(); }
    }));
    return byProvider.get(providerId)!;
  };
  const out: Record<string, ProbeResult> = {};
  await Promise.all(activeSeats().map(async (s) => { out[s.id] = await check(s.provider); }));
  return out;
}

/** keyInfo for every AI that is on, keyed by seat id. */
export function seatKeys(): Record<string, ReturnType<typeof keyInfo> & { keyEnv: string }> {
  const out: Record<string, ReturnType<typeof keyInfo> & { keyEnv: string }> = {};
  for (const s of activeSeats()) { const p = providerFor(s.provider); if (p) out[s.id] = { ...keyInfo(p.keyEnv), keyEnv: p.keyEnv }; }
  return out;
}

let warned = false;
/** One-time startup warning when OS env vars disagree with .env.local. */
export function warnShadowedKeys() {
  if (warned) return;
  warned = true;
  const names = new Set(activeSeats().map((s) => providerFor(s.provider)?.keyEnv).filter(Boolean) as string[]);
  for (const n of names) {
    const i = keyInfo(n);
    if (i.shadowed) console.warn(`[room] ${new Date().toISOString()} ${n}: Windows environment variable differs from .env.local — using .env.local.`);
    if (!i.set) console.warn(`[room] ${new Date().toISOString()} ${n} is not set.`);
  }
}
