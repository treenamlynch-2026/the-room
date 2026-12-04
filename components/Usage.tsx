"use client";
import { useEffect, useState } from "react";
import type { AgentId, Message } from "@/lib/types";
import { COST_ZONES, FILL_ZONES, contextFill, fmtTokens, fmtUsd, replyCost, zoneOf, type Zone } from "@/lib/pricing";
import type { UsageRange, UsageTotal } from "@/lib/usage";
import { api } from "./api";
import { AGENT_LABEL } from "./ui";

const ZONE_COLOR: Record<Zone | "none", string> = { green: "#3FB37F", yellow: "#E3B341", red: "#E5534B", none: "#3A4556" };
const R = 40, L = Math.PI * R; // semicircle length

/** Half-circle gauge: grey track, coloured fill up to `value` (0..1), tick marks at the zone edges, one plain word underneath. */
export function Gauge({ value, zone, label, word, ticks, title }: { value: number | null; zone: Zone | null; label: string; word: string; ticks: number[]; title: string }) {
  const v = Math.max(0, Math.min(1, value ?? 0));
  const color = ZONE_COLOR[zone ?? "none"];
  const pt = (t: number, r: number) => { const a = Math.PI * (1 - t); return [50 + r * Math.cos(a), 50 - r * Math.sin(a)]; };
  return (
    <div className="flex flex-1 flex-col items-center" title={title} aria-label={`${label}: ${word}`} role="img">
      <svg viewBox="0 0 100 58" className="w-full max-w-[120px]">
        <path d="M10 50 A40 40 0 0 1 90 50" fill="none" stroke="#1F2A3A" strokeWidth="9" strokeLinecap="round" />
        {value !== null && (
          <path d="M10 50 A40 40 0 0 1 90 50" fill="none" stroke={color} strokeWidth="9" strokeLinecap="round"
            strokeDasharray={`${Math.max(0.5, v * L)} ${L}`} />
        )}
        {ticks.map((t) => { const [x1, y1] = pt(t, 33); const [x2, y2] = pt(t, 47); return <line key={t} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#0B1018" strokeWidth="1.6" />; })}
      </svg>
      <span className="-mt-1 text-[11px] text-mute">{label}</span>
      <span className="text-xs font-medium" style={{ color: zone ? color : undefined }}>{word}</span>
    </div>
  );
}

const FILL_WORD: Record<Zone, string> = { green: "Plenty of room", yellow: "Getting long", red: "Summarize soon" };
const COST_WORD: Record<Zone, string> = { green: "Cheap", yellow: "Medium", red: "Pricey" };

/** Two gauges for one AI, read from its last finished reply in this project, plus that AI's project total. */
export function AgentGauges({ agent, messages }: { agent: AgentId; messages: Message[] }) {
  const mine = messages.filter((m) => m.author === agent && m.usage);
  const last = mine[mine.length - 1];
  const fill = last ? contextFill(last.model, last.usage) : null;
  const cost = last ? replyCost(last.model, last.usage) : null;
  let total = 0, anyEst = false, unpriced = 0;
  for (const m of mine) { const c = replyCost(m.model, m.usage); if (c) { total += c.usd; anyEst ||= c.estimate; } else unpriced++; }
  const fz = fill ? zoneOf(fill.fill, FILL_ZONES) : null;
  const cz = cost ? zoneOf(cost.usd, COST_ZONES) : null;
  const u = last?.usage;
  const fillTitle = fill
    ? `How much ${AGENT_LABEL[agent]} had to read on its last reply: ${fmtTokens(fill.tokens)} of ${fmtTokens(fill.window)} tokens (${Math.round(fill.fill * 100)}%).\nLonger chats cost more and can get slower. "Summarize older messages" below shrinks it.`
    : "No replies yet.";
  const costTitle = cost && u
    ? `Last reply ≈ ${fmtUsd(cost.usd)} at list price${cost.estimate ? " (estimate: saved before cache detail was tracked)" : ""}.\nRead ${u.inputTokens.toLocaleString()} tokens${u.cacheReadTokens ? ` (${u.cacheReadTokens.toLocaleString()} from cache, cheaper)` : ""}, wrote ${u.outputTokens.toLocaleString()}.\nGreen under ${fmtUsd(COST_ZONES.yellow)}, red from ${fmtUsd(COST_ZONES.red)}.`
    : last ? `No price on file for model "${last.model}".` : "No replies yet.";
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-[#1C2533] bg-[#0F151E] px-2 pb-1.5 pt-2">
      <div className="flex gap-2">
        <Gauge label="Chat size" value={fill?.fill ?? null} zone={fz} word={fz ? FILL_WORD[fz] : "—"} ticks={[FILL_ZONES.yellow, FILL_ZONES.red]} title={fillTitle} />
        <Gauge label="Last reply cost" value={cost ? cost.usd / COST_ZONES.max : null} zone={cz} word={cz && cost ? `${COST_WORD[cz]} · ${fmtUsd(cost.usd)}` : "—"}
          ticks={[COST_ZONES.yellow / COST_ZONES.max, COST_ZONES.red / COST_ZONES.max]} title={costTitle} />
      </div>
      <div className="text-center font-mono text-[11px] text-mute" title="This AI's estimated spend in this project, all time, at list prices.">
        this project: {fmtUsd(total)}{anyEst ? " est." : ""}{unpriced ? ` · ${unpriced} unpriced` : ""}
      </div>
    </div>
  );
}

const RANGE_LABEL: Record<UsageRange, string> = { today: "Today", month: "This month", all: "All time" };
const NEXT: Record<UsageRange, UsageRange> = { today: "month", month: "all", all: "today" };

/** Header badge: estimated spend across all projects. Click to switch Today → This month → All time. */
export function SpendBadge({ refreshKey }: { refreshKey: string }) {
  const [range, setRange] = useState<UsageRange>("today");
  const [t, setT] = useState<UsageTotal | null>(null);
  useEffect(() => { try { const r = localStorage.getItem("room.spendRange") as UsageRange | null; if (r && r in RANGE_LABEL) setRange(r); } catch {} }, []);
  useEffect(() => {
    let off = false;
    const load = () => api<UsageTotal>(`/api/usage?range=${range}`).then((x) => { if (!off) setT(x); }).catch(() => {});
    load();
    const iv = setInterval(load, 60_000);
    return () => { off = true; clearInterval(iv); };
  }, [range, refreshKey]);
  const cycle = () => { const r = NEXT[range]; setRange(r); setT(null); try { localStorage.setItem("room.spendRange", r); } catch {} };
  const title = t
    ? `Estimated API spend, all projects, ${RANGE_LABEL[range].toLowerCase()}, at list prices.\n${Object.entries(t.byAgent).map(([a, v]) => `${AGENT_LABEL[a] ?? a}: ${fmtUsd(v)}`).join(" · ")}${Object.keys(t.byAgent).length ? " · " : ""}${t.replies} replies` +
      (t.estimated ? `\n${t.estimated} older replies priced as uncached (slight over-count).` : "") +
      (t.unpriced ? `\n${t.unpriced} replies use a model with no price on file.` : "") +
      "\nYour provider bills are the real numbers. Click to switch range."
    : "Loading spend…";
  return (
    <button type="button" onClick={cycle} title={title}
      className="inline-flex h-10 flex-col items-start justify-center rounded-lg border border-line2 px-3 text-left hover:bg-[#1C2533]">
      <span className="text-[10px] uppercase tracking-wider text-mute">{RANGE_LABEL[range]} ▸</span>
      <span className="font-mono text-sm leading-tight text-ink">{t ? `${fmtUsd(t.usd)}${t.estimated ? "*" : ""}` : "…"}</span>
    </button>
  );
}
