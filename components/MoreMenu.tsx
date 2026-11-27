"use client";
import { useEffect, useRef, useState } from "react";
import { copyText } from "./ui";

type Item = { label: string; hint: string; onClick?: () => void | Promise<void>; href?: string; danger?: boolean; disabled?: boolean };

/** Header "⋯ More" menu: less-used actions live here so the header stays short. */
export function MoreMenu({ onModels, onSearch, latestRound, exportHref, onSaveHandoff, onHardReset, resetting }: {
  onModels: () => void; onSearch: () => void; latestRound: () => string; exportHref: string | null; onSaveHandoff: (() => void) | null;
  onHardReset: () => void; resetting: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<"" | "ok" | "fail">("");
  const ref = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setOpen(false); btn.current?.focus(); } };
    document.addEventListener("mousedown", down); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);
  useEffect(() => { if (open) ref.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus(); }, [open]);

  const close = () => setOpen(false);
  const items: (Item | "sep")[] = [
    { label: "Compare models", hint: "Price, speed, best use", onClick: () => { close(); onModels(); } },
    { label: "Search conversation", hint: "Find a message", onClick: () => { close(); onSearch(); } },
    { label: copied === "ok" ? "Copied ✓" : copied === "fail" ? "Copy failed" : "Copy latest", hint: "Your last message + replies",
      onClick: async () => { const ok = await copyText(latestRound()); setCopied(ok ? "ok" : "fail"); setTimeout(() => { setCopied(""); close(); }, 900); } },
    ...(onSaveHandoff ? [{ label: "Save handoff", hint: "End of meeting: save this chat", onClick: () => { close(); onSaveHandoff(); } } as Item] : []),
    ...(exportHref ? [{ label: "Export .md", hint: "Download this project", href: exportHref } as Item] : []),
    "sep",
    { label: resetting ? "Resetting…" : "Hard reset", hint: "Stop replies, reconnect AIs, reload", danger: true, disabled: resetting, onClick: () => { close(); onHardReset(); } },
  ];
  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const els = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]"));
    const i = els.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    els[(i + (e.key === "ArrowDown" ? 1 : -1) + els.length) % els.length]?.focus();
  };
  const cls = (it: Item) => `flex min-h-10 w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm outline-none focus-visible:ring-1 focus-visible:ring-human disabled:opacity-50 ${it.danger ? "text-[#F2B8B8] hover:bg-[#241414]" : "text-[#C9D1DC] hover:bg-[#151C26]"}`;

  return (
    <div ref={ref} className="relative">
      <button ref={btn} type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} title="More: compare models, search, copy, save handoff, export, hard reset"
        className="inline-flex h-10 items-center rounded-lg border border-line2 px-3 text-sm font-semibold text-[#B4BDC9] hover:bg-[#1C2533]">⋯</button>
      {open && (
        <div role="menu" aria-label="More" onKeyDown={keys}
          className="absolute right-0 top-full z-30 mt-1.5 flex w-[min(20rem,calc(100vw-2rem))] flex-col rounded-xl border border-line2 bg-shell p-1.5 shadow-2xl shadow-black/60">
          {items.map((it, i) => it === "sep" ? <div key={`s${i}`} className="my-1 h-px bg-line2" /> : it.href ? (
            <a key={it.label} role="menuitem" href={it.href} onClick={close} className={cls(it)}>
              <span className="flex-1 whitespace-nowrap">{it.label}</span><span className="text-right text-[11px] text-mute">{it.hint}</span>
            </a>
          ) : (
            <button key={i} type="button" role="menuitem" disabled={it.disabled} onClick={it.onClick} className={cls(it)}>
              <span className="flex-1 whitespace-nowrap">{it.label}</span><span className="text-right text-[11px] text-mute">{it.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
