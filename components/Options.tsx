"use client";
import { useEffect, useMemo, useState } from "react";
import { fmtTokens, fmtUsd } from "@/lib/pricing";
import { api } from "./api";
import { Btn, Dot, TONE, Toggle, type SeatInfo, type Tone } from "./ui";

type Limits = {
  perReply: { inTokens: number | null; outTokens: number | null; inUsd: number | null; outUsd: number | null };
  session: { usd: number | null; startedAt: string };
};
type Data = {
  seats: SeatInfo[];
  limits: Limits;
  session: { usd: number; replies: number; since: string };
  tones: Tone[];
  providers: { id: string; label: string; keyEnv: string; keyUrl: string; keySet: boolean }[];
  prices: Record<string, { provider: string; input: number; output: number; label: string }>;
};

const input = "w-full rounded-lg border border-line2 bg-panel px-2.5 py-2 text-sm text-ink outline-none focus:border-human";
const small = "font-mono text-[11px] text-mute";
const BUILT_IN = new Set(["claude", "chatgpt", "grok", "gemini"]);
/** Exact under 10K (limits need precision), short above. */
const tok = (n: number) => (n < 10_000 ? n.toLocaleString() : fmtTokens(n));
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/^[^a-z]+/, "").slice(0, 24);

/**
 * Options: who is in the room (switch AIs on/off, add one, pick provider/model/colour) and spending limits
 * (per reply in/out by tokens and/or dollars, plus a total per Room session). Saved to data/room.settings.json.
 */
export function OptionsDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [tab, setTab] = useState<"ais" | "limits">("ais");
  const [d, setD] = useState<Data | null>(null);
  const [seats, setSeats] = useState<SeatInfo[]>([]);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  const load = (x: Data) => { setD(x); setSeats(x.seats); setLimits(x.limits); };
  useEffect(() => { api<Data>("/api/settings/room").then(load).catch((e) => setErr(String(e))); }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onClose]);

  const save = async (extra: { newSession?: boolean } = {}) => {
    setBusy(true); setErr(""); setNote("");
    try {
      const x = await api<Data>("/api/settings/room", { method: "PUT", body: { seats, limits, ...extra } });
      load(x); onSaved(); setNote(extra.newSession ? "New session started: the session counter is back to $0." : "Saved.");
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };

  const setSeat = (i: number, patch: Partial<SeatInfo>) => setSeats((ss) => ss.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const addSeat = () => {
    const used = new Set(seats.map((s) => s.tone));
    setSeats((ss) => [...ss, { id: "", name: "", provider: "xai", model: "", deepModel: "", tone: (d?.tones || []).find((t) => !used.has(t)) ?? "gk", enabled: true }]);
  };
  const modelsFor = (prov: string) => Object.entries(d?.prices || {}).filter(([, p]) => p.provider === prov).map(([id]) => id);
  const dirty = useMemo(() => !!d && (JSON.stringify(seats) !== JSON.stringify(d.seats) || JSON.stringify(limits) !== JSON.stringify(d.limits)), [d, seats, limits]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button aria-label="Close options" className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div role="dialog" aria-label="Options" className="relative flex max-h-[92vh] w-[min(820px,100%)] flex-col gap-3 overflow-y-auto rounded-xl border border-line2 bg-shell p-5 text-sm">
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <h2 className="text-base font-semibold">Options</h2>
            <p className="mt-1 text-xs text-mute">Who is in the room, and how much they may spend. API keys stay in <code>.env.local</code>; this screen only shows whether each one is set.</p>
          </div>
          <Btn onClick={onClose}>Close</Btn>
        </div>
        <div role="tablist" className="flex gap-0.5 border-b border-line">
          {([["ais", "AIs in the room"], ["limits", "Limits"]] as const).map(([id, l]) => (
            <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
              className={`h-10 border-b-2 px-3 text-[13px] font-medium ${tab === id ? "border-[#5B9BF0] text-ink" : "border-transparent text-mute"}`}>{l}</button>
          ))}
        </div>

        {!d || !limits ? <p className="text-mute">{err || "Loading…"}</p> : tab === "ais" ? (
          <div className="flex flex-col gap-2.5">
            {seats.map((s, i) => {
              const prov = d.providers.find((p) => p.id === s.provider);
              const isNew = !d.seats.some((x) => x.id === s.id && s.id);
              const opts = modelsFor(s.provider);
              return (
                <div key={i} className={`flex flex-col gap-2 rounded-xl border bg-card p-3 ${s.enabled ? TONE[s.tone].border : "border-[#222C3A] opacity-70"}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Dot className={TONE[s.tone].dot} />
                    <strong className={TONE[s.tone].textL}>{s.name || "New AI"}</strong>
                    <span className={small}>{s.id || (s.name ? slug(s.name) : "")}</span>
                    <span className="flex-1" />
                    <Toggle on={s.enabled} label={s.enabled ? "In the room" : "Off"} onClick={() => setSeat(i, { enabled: !s.enabled })} />
                    {!BUILT_IN.has(s.id) && <Btn onClick={() => setSeats((ss) => ss.filter((_, j) => j !== i))} title="Remove this AI (its old messages stay)">Remove</Btn>}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label className="text-xs text-mute">Name (what everyone calls it, @name)
                      <input className={input} value={s.name} maxLength={40}
                        onChange={(e) => setSeat(i, { name: e.target.value, ...(isNew ? { id: slug(e.target.value) } : {}) })} />
                    </label>
                    <label className="text-xs text-mute">Company (API)
                      <select className={input} value={s.provider} disabled={!isNew} title={isNew ? "" : "Add a new AI to use a different company; this keeps old messages tidy."}
                        onChange={(e) => setSeat(i, { provider: e.target.value, model: "", deepModel: "" })}>
                        {d.providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                      </select>
                    </label>
                    <label className="text-xs text-mute">Everyday model
                      <input className={input} list={`m-${i}`} value={s.model} onChange={(e) => setSeat(i, { model: e.target.value.trim() })} placeholder="model id" />
                    </label>
                    <label className="text-xs text-mute">Deep model (Deep button / Deep review)
                      <input className={input} list={`m-${i}`} value={s.deepModel} onChange={(e) => setSeat(i, { deepModel: e.target.value.trim() })} placeholder="same as everyday if blank" />
                    </label>
                    <datalist id={`m-${i}`}>{opts.map((o) => <option key={o} value={o} />)}</datalist>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-mute">Colour</span>
                    {d.tones.map((t) => (
                      <button key={t} type="button" aria-label={`Colour ${t}`} aria-pressed={s.tone === t} onClick={() => setSeat(i, { tone: t })}
                        className={`h-5 w-5 rounded-full ${TONE[t].dot} ${s.tone === t ? "ring-2 ring-white ring-offset-2 ring-offset-card" : ""}`} />
                    ))}
                    <span className="flex-1" />
                    {prov && (prov.keySet
                      ? <span className="text-gpt-l">Key set ({prov.keyEnv})</span>
                      : <span className="text-[#F2B8B8]">No key: add <code>{prov.keyEnv}=…</code> to .env.local · <a className="underline" href={prov.keyUrl} target="_blank" rel="noreferrer">get a key</a></span>)}
                  </div>
                </div>
              );
            })}
            <div className="flex flex-wrap gap-2">
              <Btn onClick={addSeat}>+ Add an AI</Btn>
            </div>
            <p className="text-xs text-mute">Switching an AI off keeps its old messages (with its name). Each project can still pick its own models in the Agents tab. A new company needs its key in .env.local; the Room picks it up without a restart.</p>
          </div>
        ) : (
          <LimitsTab limits={limits} setLimits={setLimits} data={d} seats={seats} onNewSession={() => save({ newSession: true })} busy={busy} />
        )}

        {err && <div className="rounded-lg border border-[#6B2A2A] bg-[#241414] px-3 py-2 text-[#F2B8B8]">{err}</div>}
        {note && !err && <div className="text-xs text-gpt-l">{note}</div>}
        <div className="flex justify-end gap-2">
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn tone="human" disabled={busy || !dirty} onClick={() => save()}>{busy ? "Saving…" : "Save"}</Btn>
        </div>
      </div>
    </div>
  );
}

/** A number field where empty means "no limit". */
function NumField({ label, value, onChange, step, prefix }: { label: string; value: number | null; onChange: (v: number | null) => void; step: string; prefix?: string }) {
  return (
    <label className="text-xs text-mute">{label}
      <div className="flex items-center gap-1">
        {prefix && <span className="text-ink2">{prefix}</span>}
        <input className={input} type="number" min="0" step={step} value={value ?? ""} placeholder="no limit"
          onChange={(e) => { const n = e.target.value === "" ? null : Number(e.target.value); onChange(n !== null && Number.isFinite(n) && n > 0 ? n : null); }} />
      </div>
    </label>
  );
}

function LimitsTab({ limits, setLimits, data, seats, onNewSession, busy }: {
  limits: Limits; setLimits: (l: Limits) => void; data: Data; seats: SeatInfo[]; onNewSession: () => void; busy: boolean;
}) {
  const pr = limits.perReply;
  const set = (patch: Partial<Limits["perReply"]>) => setLimits({ ...limits, perReply: { ...pr, ...patch } });
  const on = seats.filter((s) => s.enabled);
  const price = (m: string) => data.prices[m] ?? Object.entries(data.prices).find(([k]) => m.startsWith(k + "-"))?.[1];
  /** "Claude: ≈ $0.12" for a token limit, or "Claude: ≈ 40K tokens" for a dollar limit, at each AI's everyday model. */
  const equiv = (kind: "in" | "out", tokens: number | null, usd: number | null) => {
    if (tokens === null && usd === null) return null;
    return (
      <ul className="mt-1 flex flex-col gap-0.5">
        {on.map((s) => {
          const p = price(s.model);
          if (!p) return <li key={s.id} className={small}>{s.name}: no price on file for {s.model || "(no model)"}; only the token limit applies</li>;
          const rate = kind === "in" ? p.input : p.output;
          const parts: string[] = [];
          if (tokens !== null) parts.push(`${tok(tokens)} tokens ≈ ${fmtUsd((tokens * rate) / 1e6)}`);
          if (usd !== null) parts.push(`${fmtUsd(usd)} ≈ ${tok(Math.floor((usd / rate) * 1e6))} tokens`);
          const eff = Math.min(tokens ?? Infinity, usd !== null ? (usd / rate) * 1e6 : Infinity);
          return <li key={s.id} className={small}>{s.name} ({s.model}): {parts.join(" · ")} → limit {tok(Math.floor(eff))}</li>;
        })}
      </ul>
    );
  };
  const since = new Date(data.session.since).getTime() > 0 ? new Date(data.session.since).toLocaleString() : "the beginning";
  const left = limits.session.usd !== null ? limits.session.usd - data.session.usd : null;
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-xl border border-[#222C3A] bg-card p-3">
        <strong>Each reply: what an AI may read (input)</strong>
        <p className="text-xs text-mute">Input = the whole chat, Canon, files and tool results the AI reads to answer. Over the limit, the message isn’t sent and you’re told why.</p>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <NumField label="Max input tokens" value={pr.inTokens} onChange={(v) => set({ inTokens: v })} step="1000" />
          <NumField label="Max input cost" value={pr.inUsd} onChange={(v) => set({ inUsd: v })} step="0.01" prefix="$" />
        </div>
        {equiv("in", pr.inTokens, pr.inUsd)}
      </div>
      <div className="rounded-xl border border-[#222C3A] bg-card p-3">
        <strong>Each reply: what an AI may write (output)</strong>
        <p className="text-xs text-mute">Output = the AI’s answer (and its thinking). Writing costs more than reading. The AI stops at the limit.</p>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <NumField label="Max output tokens" value={pr.outTokens} onChange={(v) => set({ outTokens: v })} step="500" />
          <NumField label="Max output cost" value={pr.outUsd} onChange={(v) => set({ outUsd: v })} step="0.01" prefix="$" />
        </div>
        {equiv("out", pr.outTokens, pr.outUsd)}
      </div>
      <div className="rounded-xl border border-[#222C3A] bg-card p-3">
        <strong>Whole Room session: total spend</strong>
        <p className="text-xs text-mute">All AIs, all projects, since the session started. When it runs out, messages aren’t sent until you start a new session or raise the limit.</p>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <NumField label="Session limit" value={limits.session.usd} onChange={(v) => setLimits({ ...limits, session: { ...limits.session, usd: v } })} step="0.5" prefix="$" />
          <div className="text-xs text-mute">Spent this session
            <div className="py-2 font-mono text-sm text-ink">{fmtUsd(data.session.usd)}{left !== null ? ` · ${fmtUsd(Math.max(0, left))} left` : ""}</div>
          </div>
        </div>
        {limits.session.usd !== null && (
          <ul className="mt-1 flex flex-col gap-0.5">
            {on.map((s) => { const p = price(s.model); return p ? <li key={s.id} className={small}>{s.name}: {fmtUsd(limits.session.usd!)} ≈ {tok(Math.floor((limits.session.usd! / p.output) * 1e6))} written or {tok(Math.floor((limits.session.usd! / p.input) * 1e6))} read</li> : null; })}
          </ul>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className={small}>Session started: {since} · {data.session.replies} replies</span>
          <span className="flex-1" />
          <Btn disabled={busy} onClick={onNewSession} title="Saves these limits too">Start a new session</Btn>
        </div>
      </div>
      <p className="text-xs text-mute">Empty = no limit. When both a token and a dollar limit are set, the smaller one wins. Dollars use list prices (Compare models); your provider’s bill is the real number.</p>
    </div>
  );
}
