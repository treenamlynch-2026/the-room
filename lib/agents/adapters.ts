import type Anthropic from "@anthropic-ai/sdk";
import type OpenAI from "openai";
import { anthropicClient, keyInfo, openaiCompatClient, type KeyName } from "../keys";
import type { AgentAdapter, AgentEvent, AgentId, AgentRequest, Part } from "../types";
import { AGENT_NAME } from "../members";
import { providerFor, type Provider } from "../providers";
import { activeSeats, seatById, type Seat } from "../settings";
import { MAX_TOOL_ROUNDS, TOOLS, runTool, toolNote, toolsEnabled } from "../tools";

type NTurn = { role: "user" | "assistant"; parts: Part[] };

/** Merge consecutive same-role turns and guarantee the list starts and ends with a user turn. */
function normalizeTurns(turns: AgentRequest["turns"]): NTurn[] {
  const out: NTurn[] = [];
  for (const t of turns) {
    const parts: Part[] = typeof t.content === "string" ? [{ type: "text", text: t.content }] : t.content;
    const kept = parts.filter((p) => p.type !== "text" || p.text.trim());
    if (!kept.length) continue;
    const last = out[out.length - 1];
    if (last && last.role === t.role) last.parts.push(...kept);
    else out.push({ role: t.role, parts: [...kept] });
  }
  if (!out.length || out[0].role !== "user") out.unshift({ role: "user", parts: [{ type: "text", text: "(conversation start)" }] });
  if (out[out.length - 1].role !== "user") out.push({ role: "user", parts: [{ type: "text", text: "(continue)" }] });
  return out;
}

const textOf = (parts: Part[]) => parts.map((p) => (p.type === "text" ? p.text : "")).filter(Boolean).join("\n\n");

/** OpenAI Responses API input items. */
function toOpenAI(turns: NTurn[]) {
  return turns.map((t) => {
    if (t.role === "assistant") return { role: "assistant" as const, content: textOf(t.parts) };
    return {
      role: "user" as const,
      content: t.parts.map((p) =>
        p.type === "text" ? { type: "input_text" as const, text: p.text }
        : p.type === "image" ? { type: "input_image" as const, image_url: `data:${p.mime};base64,${p.data}`, detail: "auto" as const }
        : { type: "input_file" as const, filename: p.name, file_data: `data:application/pdf;base64,${p.data}` }),
    };
  });
}

/** Anthropic Messages API messages, with prompt-cache breakpoints where the context marks them. */
function toAnthropic(turns: NTurn[]): Anthropic.MessageParam[] {
  return turns.map((t) => {
    if (t.role === "assistant") return { role: "assistant", content: textOf(t.parts) };
    return {
      role: "user",
      content: t.parts.map((p): Anthropic.ContentBlockParam => {
        const cache = p.cache ? { cache_control: { type: "ephemeral" as const } } : {};
        if (p.type === "text") return { type: "text", text: p.text, ...cache };
        if (p.type === "image") return { type: "image", source: { type: "base64", media_type: p.mime as "image/webp", data: p.data }, ...cache };
        return { type: "document", source: { type: "base64", media_type: "application/pdf", data: p.data }, title: p.name, ...cache };
      }),
    };
  });
}

/** Error text, plus the underlying network cause when there is one (e.g. "Connection error. (ECONNREFUSED)"). */
const errMsg = (e: unknown) => {
  if (!(e instanceof Error)) return String(e);
  const c = (e as { cause?: unknown }).cause;
  const why = c instanceof Error ? ((c as { code?: string }).code || c.message) : "";
  return why && !e.message.includes(why) ? `${e.message} (${why})` : e.message;
};
const statusOf = (e: unknown) => (e && typeof e === "object" && "status" in e && typeof (e as { status: unknown }).status === "number" ? (e as { status: number }).status : undefined);

/** Connection drops, timeouts, rate limits, overloads and 5xx are worth retrying; auth and bad requests are not. */
export function isRetryable(e: unknown): boolean {
  const s = statusOf(e);
  if (s === undefined) return !/abort/i.test(errMsg(e)); // network-level: ECONNRESET, fetch failed, socket hang up, timeouts
  return s === 408 || s === 409 || s === 429 || s >= 500;
}

/** Output tokens still allowed on this reply (per-reply and session limits), or undefined for no limit. */
const outLeft = (req: AgentRequest, used: number) => (req.maxOutputTokens === undefined ? undefined : Math.max(0, req.maxOutputTokens - used));
/** True when another tool round would go past the per-reply input or output limit. */
const overLimit = (req: AgentRequest, inTok: number, outTok: number) =>
  (req.maxInputTokens !== undefined && inTok >= req.maxInputTokens) || (req.maxOutputTokens !== undefined && outTok >= req.maxOutputTokens);
const LIMIT_NOTE = "\n\n*(Stopped here: this reply hit a spending/size limit set in Options.)*";

function describe(provider: string, key: KeyName, e: unknown): string {
  const s = statusOf(e), msg = errMsg(e);
  if (s === 401 || s === 403) {
    const k = keyInfo(key);
    return `${provider} rejected the API key (${k.tail ?? "none"}, from ${k.source}). Fix ${key} in .env.local, then Retry — the Room re-reads it, no restart needed. [${msg}]`;
  }
  return msg;
}

/** OpenAI Responses API (ChatGPT). */
function openaiResponsesAdapter(seat: Seat, p: Provider): AgentAdapter { return {
  id: seat.id,
  async *send(req): AsyncIterable<AgentEvent> {
    const client = openaiCompatClient(p.id);
    if (!client) { yield { type: "error", message: `${p.keyEnv} is not set in .env.local` }; return; }
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let input: any[] = toOpenAI(normalizeTurns(req.turns));
      const useTools = toolsEnabled();
      const tools = TOOLS.map((t) => ({ type: "function" as const, name: t.name, description: t.description, parameters: t.parameters, strict: false }));
      let inTok = 0, outTok = 0, readTok = 0, ctxTok = 0, model: string | undefined, gotAny = false;
      const usageNow = () => ({ inputTokens: inTok, outputTokens: outTok, cacheReadTokens: readTok, contextTokens: ctxTok });
      for (let round = 0; ; round++) {
        const offerTools = useTools && round < MAX_TOOL_ROUNDS();
        const left = outLeft(req, outTok);
        const stream = await client.responses.create(
          { model: req.model, instructions: req.system, input, stream: true, ...(offerTools ? { tools } : {}), ...(left !== undefined ? { max_output_tokens: Math.max(16, left) } : {}) },
          { signal: req.signal }
        );
        let got = false, completed: OpenAIResponse | null = null;
        for await (const ev of stream) {
          if (ev.type === "response.output_text.delta") { got = gotAny = true; yield { type: "delta", text: ev.delta }; }
          else if (ev.type === "response.completed") { completed = ev.response as OpenAIResponse; break; }
          else if (ev.type === "response.failed") {
            const code = ev.response.error?.code || "";
            yield { type: "error", message: ev.response.error?.message || "OpenAI response failed", retryable: /server_error|rate_limit/.test(code) }; return;
          } else if (ev.type === "error") {
            yield { type: "error", message: ev.message, retryable: true }; return;
          }
        }
        if (!completed) {
          // Ended without response.completed (e.g. response.incomplete at the token limit): keep partial text;
          // an empty, unterminated stream is a dropped connection, so let the runner retry it.
          if (got || gotAny) yield { type: "done", model, usage: inTok ? usageNow() : undefined };
          else yield { type: "error", message: "OpenAI stream closed before any output", retryable: true };
          return;
        }
        model = completed.model;
        const roundIn = completed.usage?.input_tokens ?? 0; // includes cached input
        inTok += roundIn; outTok += completed.usage?.output_tokens ?? 0; ctxTok = Math.max(ctxTok, roundIn);
        readTok += completed.usage?.input_tokens_details?.cached_tokens ?? 0;
        const calls = (completed.output || []).filter((o) => o.type === "function_call") as { type: "function_call"; name: string; arguments: string; call_id: string }[];
        if (!calls.length || !offerTools) { yield { type: "done", model, usage: usageNow() }; return; }
        if (overLimit(req, inTok, outTok)) { yield { type: "delta", text: LIMIT_NOTE }; yield { type: "done", model, usage: usageNow() }; return; }
        input = [...input, ...completed.output];
        for (const c of calls) {
          let args: unknown = {};
          try { args = JSON.parse(c.arguments || "{}"); } catch {}
          yield { type: "delta", text: toolNote(c.name, args) };
          const r = await runTool(c.name, args, req.toolCtx);
          input.push({ type: "function_call_output", call_id: c.call_id, output: r.ok ? r.text : `ERROR: ${r.text}` });
        }
      }
    } catch (e) {
      if (req.signal.aborted) return;
      yield { type: "error", message: describe(p.label, p.keyEnv, e), retryable: isRetryable(e) };
    }
  },
}; }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type OpenAIResponse = { model: string; usage?: { input_tokens: number; output_tokens: number; input_tokens_details?: { cached_tokens?: number } | null } | null; output: any[] };

/**
 * Anthropic system blocks. With `systemVolatileFrom`, the stable prefix gets the cache breakpoint and the
 * changing tail (tasks, summary, older-messages line) follows uncached, so tail changes don't re-cache the prefix.
 */
export function systemBlocks(req: Pick<AgentRequest, "system" | "systemVolatileFrom">): Anthropic.TextBlockParam[] {
  const i = req.systemVolatileFrom;
  if (i === undefined || i <= 0 || i >= req.system.length) return [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }];
  const stable = req.system.slice(0, i), volatile = req.system.slice(i);
  if (!volatile.trim()) return [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }];
  return [
    { type: "text", text: stable, cache_control: { type: "ephemeral" } },
    { type: "text", text: volatile },
  ];
}

/** Anthropic Messages API (Claude). */
function anthropicAdapter(seat: Seat, p: Provider): AgentAdapter { return {
  id: seat.id,
  async *send(req): AsyncIterable<AgentEvent> {
    const client = anthropicClient();
    if (!client) { yield { type: "error", message: `${p.keyEnv} is not set in .env.local` }; return; }
    try {
      const messages = toAnthropic(normalizeTurns(req.turns));
      const useTools = toolsEnabled();
      const tools: Anthropic.Tool[] = TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Tool.InputSchema }));
      let inTok = 0, outTok = 0, readTok = 0, writeTok = 0, ctxTok = 0, model: string | undefined;
      for (let round = 0; ; round++) {
        const offerTools = useTools && round < MAX_TOOL_ROUNDS();
        const stream = client.messages.stream(
          {
            model: req.model,
            max_tokens: Math.max(16, Math.min(Number(process.env.ANTHROPIC_MAX_TOKENS) || 8000, outLeft(req, outTok) ?? Infinity)),
            system: systemBlocks(req),
            messages,
            ...(offerTools ? { tools } : {}),
          },
          { signal: req.signal }
        );
        for await (const ev of stream) {
          if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") yield { type: "delta", text: ev.delta.text };
        }
        const final = await stream.finalMessage();
        model = final.model;
        const rd = final.usage.cache_read_input_tokens ?? 0, wr = final.usage.cache_creation_input_tokens ?? 0;
        const roundIn = final.usage.input_tokens + rd + wr; // input_tokens excludes cached input
        inTok += roundIn; readTok += rd; writeTok += wr; ctxTok = Math.max(ctxTok, roundIn);
        outTok += final.usage.output_tokens;
        const uses = final.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
        const usage = { inputTokens: inTok, outputTokens: outTok, cacheReadTokens: readTok, cacheWriteTokens: writeTok, contextTokens: ctxTok };
        if (final.stop_reason !== "tool_use" || !uses.length || !offerTools) { yield { type: "done", model, usage }; return; }
        if (overLimit(req, inTok, outTok)) { yield { type: "delta", text: LIMIT_NOTE }; yield { type: "done", model, usage }; return; }
        messages.push({ role: "assistant", content: final.content as Anthropic.ContentBlockParam[] });
        const results: Anthropic.ToolResultBlockParam[] = [];
        for (const u of uses) {
          yield { type: "delta", text: toolNote(u.name, u.input) };
          const r = await runTool(u.name, u.input, req.toolCtx);
          results.push({ type: "tool_result", tool_use_id: u.id, content: r.text, ...(r.ok ? {} : { is_error: true }) });
        }
        messages.push({ role: "user", content: results });
      }
    } catch (e) {
      if (req.signal.aborted) return;
      yield { type: "error", message: describe(p.label, p.keyEnv, e), retryable: isRetryable(e) };
    }
  },
}; }


/** OpenAI Chat Completions messages, for providers that speak it (xAI, Gemini, …). PDFs become a note: not all of them read PDFs. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toChat(system: string, turns: NTurn[]): any[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: any[] = [{ role: "system", content: system }];
  for (const t of turns) {
    if (t.role === "assistant") { out.push({ role: "assistant", content: textOf(t.parts) }); continue; }
    out.push({
      role: "user",
      content: t.parts.map((p) =>
        p.type === "text" ? { type: "text", text: p.text }
        : p.type === "image" ? { type: "image_url", image_url: { url: `data:${p.mime};base64,${p.data}` } }
        : { type: "text", text: `[PDF “${p.name}” is attached, but this AI can’t open PDFs here. Ask for the text if you need it.]` }),
    });
  }
  return out;
}

type ChatCall = { id: string; name: string; args: string; extra?: unknown };

/** OpenAI Chat Completions (xAI Grok, Google Gemini and any other OpenAI-compatible API). */
function chatAdapter(seat: Seat, p: Provider): AgentAdapter { return {
  id: seat.id,
  async *send(req): AsyncIterable<AgentEvent> {
    const client = openaiCompatClient(p.id);
    if (!client) { yield { type: "error", message: `${p.keyEnv} is not set in .env.local` }; return; }
    try {
      const messages = toChat(req.system, normalizeTurns(req.turns));
      const useTools = toolsEnabled();
      const tools = TOOLS.map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.parameters } }));
      let inTok = 0, outTok = 0, readTok = 0, ctxTok = 0, model: string | undefined, gotAny = false;
      const usageNow = () => ({ inputTokens: inTok, outputTokens: outTok, cacheReadTokens: readTok, contextTokens: ctxTok });
      for (let round = 0; ; round++) {
        const offerTools = useTools && round < MAX_TOOL_ROUNDS();
        const left = outLeft(req, outTok);
        const stream = await client.chat.completions.create(
          { model: req.model, messages, stream: true, stream_options: { include_usage: true },
            ...(offerTools ? { tools } : {}), ...(left !== undefined ? { max_tokens: Math.max(16, left) } : {}) },
          { signal: req.signal }
        ) as unknown as AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>;
        let text = "";
        const calls: ChatCall[] = [];
        let usage: OpenAI.CompletionUsage | null = null;
        for await (const ch of stream) {
          if (ch.model) model = ch.model;
          if (ch.usage) usage = ch.usage;
          const d = ch.choices?.[0]?.delta;
          if (!d) continue;
          if (d.content) { text += d.content; gotAny = true; yield { type: "delta", text: d.content }; }
          for (const tc of d.tool_calls || []) {
            const i = tc.index ?? calls.length;
            const c = (calls[i] ??= { id: "", name: "", args: "" });
            if (tc.id) c.id = tc.id;
            if (tc.function?.name) c.name += tc.function.name;
            if (tc.function?.arguments) c.args += tc.function.arguments;
            const extra = (tc as unknown as { extra_content?: unknown }).extra_content; // Gemini thought signature: must be sent back
            if (extra) c.extra = extra;
          }
        }
        if (usage) {
          const prompt = usage.prompt_tokens ?? 0;
          // Some APIs count reasoning inside completion_tokens, others only in total_tokens: take whichever is larger.
          const completion = Math.max(usage.completion_tokens ?? 0, (usage.total_tokens ?? 0) - prompt);
          inTok += prompt; outTok += completion; ctxTok = Math.max(ctxTok, prompt);
          readTok += usage.prompt_tokens_details?.cached_tokens ?? 0;
        }
        const real = calls.filter((c) => c && c.name);
        if (!real.length || !offerTools) {
          if (!gotAny && !usage) { yield { type: "error", message: `${p.label} stream closed before any output`, retryable: true }; return; }
          yield { type: "done", model, usage: inTok ? usageNow() : undefined }; return;
        }
        if (overLimit(req, inTok, outTok)) { yield { type: "delta", text: LIMIT_NOTE }; yield { type: "done", model, usage: usageNow() }; return; }
        messages.push({
          role: "assistant", content: text || null,
          tool_calls: real.map((c, i) => ({ id: c.id || `call_${round}_${i}`, type: "function", function: { name: c.name, arguments: c.args || "{}" }, ...(c.extra ? { extra_content: c.extra } : {}) })),
        });
        for (const [i, c] of real.entries()) {
          let args: unknown = {};
          try { args = JSON.parse(c.args || "{}"); } catch {}
          yield { type: "delta", text: toolNote(c.name, args) };
          const r = await runTool(c.name, args, req.toolCtx);
          messages.push({ role: "tool", tool_call_id: c.id || `call_${round}_${i}`, content: r.ok ? r.text : `ERROR: ${r.text}` });
        }
      }
    } catch (e) {
      if (req.signal.aborted) return;
      yield { type: "error", message: describe(p.label, p.keyEnv, e), retryable: isRetryable(e) };
    }
  },
}; }

/** Mock fault injection: a last turn containing "#mockfail<N>" fails the first N attempts per agent with a retryable error. */
const mockFails = new Map<string, number>();

/** MOCK_AGENTS=1: fake streaming replies, no API calls, no cost. For testing the room itself. */
function mockAdapter(id: AgentId): AgentAdapter {
  return {
    id,
    async *send(req) {
      const turns = normalizeTurns(req.turns);
      const all = turns.flatMap((t) => t.parts);
      const last = textOf(turns[turns.length - 1].parts);
      const fail = last.match(/#mockfail(\d)/);
      if (fail) {
        const key = id + "|" + last, n = mockFails.get(key) ?? 0;
        if (n < Number(fail[1])) { mockFails.set(key, n + 1); yield { type: "error", message: `mock connection reset (attempt ${n + 1})`, retryable: true }; return; }
      }
      const tool = last.match(/#mocktool\s+(\w+)\s*(\{[^\n]*\})?/);
      if (tool) {
        let args: unknown = {}; try { args = JSON.parse(tool[2] || "{}"); } catch {}
        yield { type: "delta", text: toolNote(tool[1], args) };
        const r = await runTool(tool[1], args, req.toolCtx);
        yield { type: "delta", text: `**Mock ${AGENT_NAME[id]}** tool result (${r.ok ? "ok" : "error"}):\n\n\`\`\`\n${r.text}\n\`\`\`` };
        yield { type: "done", model: req.model + " (mock)" };
        return;
      }
      const canon = (req.system.match(/^## \[P\d\]/gm) || []).length;
      const imgs = all.filter((p) => p.type === "image").length, pdfs = all.filter((p) => p.type === "pdf").length;
      const reply = `**Mock ${AGENT_NAME[id]} reply** (no API call).\n\n- Context: ${canon} canon entries, ${turns.length} turns, ${imgs} images, ${pdfs} PDFs, model \`${req.model}\`\n- Last turn: “${last.slice(0, 120).replace(/\n/g, " ")}”`;
      for (const word of reply.split(/(?<= )/)) {
        if (req.signal.aborted) return;
        await new Promise((r) => setTimeout(r, Number(process.env.MOCK_DELAY_MS) || 25));
        yield { type: "delta", text: word };
      }
      yield { type: "done", model: req.model + " (mock)", usage: { inputTokens: req.system.length >> 2, outputTokens: reply.length >> 2, contextTokens: req.system.length >> 2 } };
    },
  };
}

/** The adapter for one AI seat: picked by its provider's API style. MOCK_AGENTS=1 gives free fake replies. */
export function adapterFor(id: AgentId): AgentAdapter {
  const seat = seatById(id);
  if (process.env.MOCK_AGENTS === "1") return mockAdapter(id);
  const p = seat ? providerFor(seat.provider) : null;
  if (!seat || !p) return { id, async *send() { yield { type: "error", message: `No AI called “${id}” is set up. Check Options › AIs.` }; } };
  return p.kind === "anthropic" ? anthropicAdapter(seat, p) : p.kind === "openai-responses" ? openaiResponsesAdapter(seat, p) : chatAdapter(seat, p);
}

/** Collect a full (non-streamed-to-client) response, e.g. for summaries. */
export async function complete(agent: AgentId, req: AgentRequest): Promise<string> {
  let text = "";
  for await (const ev of adapterFor(agent).send(req)) {
    if (ev.type === "delta") text += ev.text;
    if (ev.type === "error") throw new Error(ev.message);
  }
  return text;
}

/** Models each AI's provider offers (for the dropdowns), keyed by seat id. Seats on the same provider share one lookup. */
export async function listModels(): Promise<Record<AgentId, string[]>> {
  const byProvider = new Map<string, Promise<string[]>>();
  const load = (providerId: string) => {
    if (!byProvider.has(providerId)) byProvider.set(providerId, (async () => {
      const p = providerFor(providerId);
      if (!p) return [];
      const ids: string[] = [];
      try {
        if (p.kind === "anthropic") { const c = anthropicClient(); if (c) for await (const m of c.models.list()) ids.push(m.id); }
        else { const c = openaiCompatClient(providerId); if (c) for await (const m of c.models.list()) ids.push(m.id.replace(/^models\//, "")); }
      } catch {}
      return ids.filter((m) => !p.modelFilter || p.modelFilter.test(m)).sort();
    })());
    return byProvider.get(providerId)!;
  };
  const out: Record<AgentId, string[]> = {};
  await Promise.all(activeSeats().map(async (s) => { out[s.id] = await load(s.provider); }));
  return out;
}
