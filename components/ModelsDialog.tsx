"use client";
import { useEffect, useState } from "react";
import type { AgentId, Project } from "@/lib/types";
import { PRICES, TYPICAL, fmtTokens, fmtUsd, priceFor, typicalCost } from "@/lib/pricing";
import { api } from "./api";
import { AGENT_LABEL, Btn, SEATS, TONE, activeIds } from "./ui";

/** Pop-up guide: what each model costs, how fast it is, and what it's best for. Reads the same price list as the gauges. */
export function ModelsDialog({ project, onClose }: { project: Project | null; onClose: () => void }) {
  const [available, setAvailable] = useState<Record<AgentId, string[]> | null>(null);
  useEffect(() => { api<Record<AgentId, string[]>>("/api/models").then(setAvailable).catch(() => setAvailable(null)); }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onClose]);

  const ids = Object.keys(PRICES);
  const cheapest = Math.min(...ids.map((id) => typicalCost(PRICES[id])));
  const uses = (id: string) => {
    if (!project) return [];
    const tags: string[] = [];
    for (const a of activeIds()) {
      if (priceFor(project.models[a]) === PRICES[id]) tags.push(`${AGENT_LABEL[a]} everyday`);
      if (priceFor(project.deepModels[a]) === PRICES[id]) tags.push(`${AGENT_LABEL[a]} deep`);
    }
    return tags;
  };
  const unpriced = available ? Array.from(new Set(Object.values(available).flat())).filter((m) => !priceFor(m)) : [];
  /** Colour dot per provider: the colour of the first AI that uses it. */
  const provDot = (prov: string) => TONE[SEATS.all.find((s) => s.provider === prov)?.tone ?? "gk"].dot;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button aria-label="Close model guide" className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div role="dialog" aria-label="Compare models" className="relative flex max-h-[90vh] w-[min(760px,100%)] flex-col gap-4 overflow-y-auto rounded-xl border border-line2 bg-shell p-5 text-sm">
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <h2 className="text-base font-semibold">Compare models</h2>
            <p className="mt-1 text-xs text-mute">Pick the model per AI in the Agents tab. Everyday = normal replies. Deep = the Deep button and Deep review.</p>
          </div>
          <Btn onClick={onClose}>Close</Btn>
        </div>
        <div className="flex flex-col gap-2.5">
          {ids.map((id) => {
            const p = PRICES[id], t = typicalCost(p), tags = uses(id);
            return (
              <div key={id} className="rounded-xl border border-[#222C3A] bg-card p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`inline-block h-2 w-2 rounded-full ${provDot(p.provider)}`} />
                  <strong>{p.label}</strong>
                  <span className="font-mono text-[11px] text-mute">{id}</span>
                  {tags.map((x) => <span key={x} className="rounded-md bg-[#1F2A3A] px-1.5 py-0.5 text-[11px] text-[#B7D3FA]">in use: {x}</span>)}
                </div>
                <p className="mt-1.5 text-ink2">{p.bestFor}</p>
                <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
                  <Fact k="Typical reply" v={`${fmtUsd(t)}${t > cheapest * 1.01 ? ` (${(t / cheapest).toFixed(1)}×)` : " (cheapest)"}`} />
                  <Fact k="Speed" v={p.speed} />
                  <Fact k="Memory" v={`${fmtTokens(p.window)} tokens`} />
                  <Fact k="Per 1M read / written" v={`$${p.input} / $${p.output}`} />
                </div>
              </div>
            );
          })}
        </div>
        <div className="flex flex-col gap-1 text-xs text-mute">
          <p>“Typical reply” = the AI reads {fmtTokens(TYPICAL.read)} tokens and writes {fmtTokens(TYPICAL.write)}, nothing cached. Real replies vary; the gauges in the Agents tab show the real cost.</p>
          <p>Writing costs 5× more than reading, so long answers cost more than long chats. Parts it re-reads from cache cost 1/10th to 1/20th.</p>
          {PRICES["gpt-6.1-sol"].longContextOver && <p>GPT models charge 2× to read and 1.5× to write when one reply reads over {fmtTokens(PRICES["gpt-6.1-sol"].longContextOver)} tokens.</p>}
          {unpriced.length > 0 && <p>Also offered by your keys, no price on file: {unpriced.slice(0, 12).join(", ")}{unpriced.length > 12 ? `, +${unpriced.length - 12} more` : ""}.</p>}
          <p>List prices checked 2026-11-22 (Claude, GPT) and 2026-12-04 (Grok, Gemini) on the providers’ own pages. Your provider bill is the real number.</p>
        </div>
      </div>
    </div>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return <div><div className="text-mute">{k}</div><div className="font-mono text-ink">{v}</div></div>;
}
