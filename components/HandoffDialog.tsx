"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { handoffFileName } from "@/lib/handoff-name";
import { HANDOFF_MAX_CHARS } from "@/lib/handoff-limits";
import { api } from "./api";
import { Btn } from "./ui";

type Item = { file: string; title: string; projectId: string | null; projectName: string | null; savedAt: string | null };
type Size = { chars: number; cap: number; over: number; ok: boolean };
type Overflow = { section: string; lines: number; cap: number };
type Draft = { aiMarkdown: string; preview: string; size: Size; overflow: Overflow[]; replaced: string[]; input?: { chars: number; cap: number; messages: number } };

const SECTION_LABEL: Record<string, string> = { decisions: "Decisions", tasks: "Open tasks", ruledOut: "Ruled out", openQuestions: "Open questions" };

async function post(url: string, body: unknown) {
  try {
    const res = await fetch(url, { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data: data as Record<string, unknown> };
  } catch { return { ok: false, status: 0, data: { error: "The Room server is unreachable" } as Record<string, unknown> }; }
}

/** End-of-meeting Save: pick Update or Save as new, one AI draft, review/edit, then write. Nothing is written until Save. */
export function HandoffDialog({ pid, projectName, onClose }: { pid: string; projectName: string; onClose: () => void }) {
  const [list, setList] = useState<{ roomFolder: boolean; items: Item[] } | null>(null);
  const [mode, setMode] = useState<"new" | "update">("new");
  const [title, setTitle] = useState(projectName);
  const [updateFile, setUpdateFile] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"" | "draft" | "shorten" | "save">("");
  const [err, setErr] = useState("");
  const [bigInput, setBigInput] = useState<{ chars: number; cap: number; over: number } | null>(null);
  const [shortened, setShortened] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [done, setDone] = useState<{ file: string; prev: string | null } | null>(null);
  const previewSeq = useRef(0);

  useEffect(() => {
    api<{ roomFolder: boolean; items: Item[] }>(`/api/projects/${pid}/handoff`).then((d) => {
      setList(d);
      const mine = d.items.find((i) => i.projectId === pid);
      if (mine) { setMode("update"); setUpdateFile(mine.file); setTitle(mine.title); }
      else if (d.items[0]) setUpdateFile(d.items[0].file);
    }).catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, [pid]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) { e.preventDefault(); onClose(); } };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onClose, busy]);

  const newFile = useMemo(() => { try { return { file: handoffFileName(title), error: "" }; } catch (e) { return { file: "", error: e instanceof Error ? e.message : String(e) }; } }, [title]);
  const nameTaken = mode === "new" && !!newFile.file && !!list?.items.some((i) => i.file === newFile.file);
  const pickedItem = list?.items.find((i) => i.file === updateFile);
  const canDraft = !!list?.roomFolder && !busy && (mode === "update" ? !!pickedItem : !!newFile.file && !nameTaken);

  // Exact size after edits: rebuilt on the server (no AI), a moment after typing stops.
  useEffect(() => {
    if (!draft) return;
    const seq = ++previewSeq.current;
    const t = setTimeout(async () => {
      const r = await post(`/api/projects/${pid}/handoff/preview`, { title, aiMarkdown: text });
      if (seq === previewSeq.current && r.ok) setDraft((d) => (d ? { ...d, ...(r.data as Partial<Draft>) } : d));
    }, 400);
    return () => clearTimeout(t);
  }, [text, title, pid, draft?.aiMarkdown]);

  const runDraft = async (opts: { shortenOf?: string; allowLargeInput?: boolean } = {}) => {
    setErr(""); setBusy(opts.shortenOf ? "shorten" : "draft");
    const r = await post(`/api/projects/${pid}/handoff/draft`, { title, updateFile: mode === "update" ? updateFile : null, ...opts });
    setBusy("");
    if (r.status === 413 && r.data.code === "input_over_cap") { setBigInput(r.data.input as { chars: number; cap: number; over: number }); return; }
    if (!r.ok) { setErr(String(r.data.error || `Draft failed (${r.status})`)); return; }
    setBigInput(null);
    const d = r.data as unknown as Draft;
    setDraft(d); setText(d.aiMarkdown);
    if (opts.shortenOf) setShortened(true);
  };

  const save = async (allowOverCap: boolean) => {
    setErr(""); setBusy("save");
    const r = await post(`/api/projects/${pid}/handoff`, { title, mode, file: mode === "update" ? updateFile : undefined, aiMarkdown: text, allowOverCap });
    setBusy("");
    if (!r.ok) { setErr(String(r.data.error || `Save failed (${r.status})`)); return; }
    setDone({ file: String(r.data.file), prev: (r.data.prev as string | null) ?? null });
  };

  const size = draft?.size;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button aria-label="Close save handoff" className="absolute inset-0 bg-black/60" onClick={() => !busy && onClose()} />
      <div role="dialog" aria-label="Save handoff" className="relative flex max-h-[92vh] w-[min(820px,100%)] flex-col gap-3 overflow-y-auto rounded-xl border border-line2 bg-shell p-5 text-sm">
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <h2 className="text-base font-semibold">Save handoff</h2>
            <p className="mt-1 text-xs text-mute">Covers this chat only. Decisions and Open tasks come straight from the Decisions and Tasks tabs; change them there. Nothing is written until you click Save.</p>
          </div>
          <Btn onClick={onClose} disabled={!!busy}>{done ? "Close" : "Cancel"}</Btn>
        </div>

        {!list && !err && <p className="text-xs text-mute">Loading handoffs…</p>}
        {list && !list.roomFolder && <p className="rounded-lg bg-[#241414] p-3 text-xs text-[#F2B8B8]">No Room folder is set, so there is nowhere to save. Pick one under Folders first.</p>}

        {done ? (
          <p className="rounded-lg bg-[#10251F] p-3 text-xs text-gpt-l">Saved <span className="font-mono">{done.file}</span> in the Room folder&apos;s Shared folder.{done.prev ? <> The old version is kept as <span className="font-mono">{done.prev}</span>.</> : null}</p>
        ) : list?.roomFolder && (
          <>
            <fieldset className="flex flex-col gap-2 rounded-xl border border-[#222C3A] bg-card p-3" disabled={!!busy}>
              <div className="flex flex-wrap gap-4 text-xs">
                <label className="flex items-center gap-1.5"><input type="radio" checked={mode === "update"} disabled={!list.items.length} onChange={() => { setMode("update"); setDraft(null); if (pickedItem) setTitle(pickedItem.title); }} /> Update existing</label>
                <label className="flex items-center gap-1.5"><input type="radio" checked={mode === "new"} onChange={() => { setMode("new"); setDraft(null); }} /> Save as new</label>
              </div>
              {mode === "update" && (
                <select value={updateFile} onChange={(e) => { setUpdateFile(e.target.value); const it = list.items.find((i) => i.file === e.target.value); if (it) setTitle(it.title); setDraft(null); }}
                  className="h-9 rounded-lg border border-line2 bg-shell px-2 text-xs">
                  {list.items.map((i) => <option key={i.file} value={i.file}>{i.title} — {i.file}{i.projectId === pid ? " (this chat)" : ""}</option>)}
                </select>
              )}
              <label className="flex flex-col gap-1 text-xs text-mute">Name
                <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} className="h-9 rounded-lg border border-line2 bg-shell px-2 text-sm text-ink" />
              </label>
              {mode === "new" && <p className={`text-xs ${newFile.error || nameTaken ? "text-[#F2B8B8]" : "text-mute"}`}>
                {newFile.error || (nameTaken ? `${newFile.file} already exists. Pick another name, or choose Update existing.` : <>File: <span className="font-mono">{newFile.file}</span></>)}
              </p>}
              {mode === "update" && pickedItem && <p className="text-xs text-mute">Updates <span className="font-mono">{pickedItem.file}</span>. The current version is copied to <span className="font-mono">{pickedItem.file}.prev</span> first.</p>}
              <div><Btn tone="cl" disabled={!canDraft} onClick={() => runDraft()}>{busy === "draft" ? "Drafting…" : draft ? "Redraft (1 AI call)" : "Draft (1 AI call)"}</Btn></div>
            </fieldset>

            {bigInput && (
              <div className="rounded-lg bg-[#241414] p-3 text-xs text-[#F2B8B8]">
                <p>The chat text sent to the AI is {bigInput.chars.toLocaleString()} characters; the cap is {bigInput.cap.toLocaleString()} ({bigInput.over.toLocaleString()} over). Nothing was cut and nothing was sent.</p>
                <div className="mt-2 flex gap-2"><Btn onClick={() => runDraft({ allowLargeInput: true })} disabled={!!busy}>Draft anyway</Btn><Btn onClick={() => setBigInput(null)}>Cancel</Btn></div>
              </div>
            )}

            {draft && (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className={size && !size.ok ? "font-semibold text-[#F2B8B8]" : "text-mute"}>
                    Size: {size?.chars.toLocaleString()} / {(size?.cap ?? HANDOFF_MAX_CHARS).toLocaleString()} characters{size && !size.ok ? ` (${size.over.toLocaleString()} over)` : ""}
                  </span>
                  <span className="flex-1" />
                  <Btn onClick={() => setShowPreview((v) => !v)}>{showPreview ? "Hide full file" : "Show full file"}</Btn>
                </div>
                {draft.overflow.length > 0 && (
                  <div className="rounded-lg bg-[#2A2212] p-2.5 text-xs text-[#F2D9A8]">
                    Over a line limit (everything is kept; you decide):
                    <ul className="ml-4 list-disc">{draft.overflow.map((o) => <li key={o.section}>{SECTION_LABEL[o.section] || o.section}: {o.lines} lines, limit {o.cap}</li>)}</ul>
                    {draft.overflow.some((o) => o.section === "decisions" || o.section === "tasks") && <p className="mt-1">Decisions/tasks: archive the ones that are finished in their tabs, or save anyway.</p>}
                  </div>
                )}
                {draft.replaced.length > 0 && <p className="text-xs text-mute">The AI also wrote {draft.replaced.join(" and ")}; those sections always come from the database, so its version is not used.</p>}
                <label className="text-xs text-mute" htmlFor="handoff-text">AI-written sections (edit freely)</label>
                <textarea id="handoff-text" value={text} onChange={(e) => setText(e.target.value)} disabled={!!busy} rows={14}
                  className="min-h-48 rounded-lg border border-line2 bg-card p-2.5 font-mono text-xs text-ink" />
                {showPreview && <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg border border-[#222C3A] bg-card p-2.5 text-[11px] text-ink2">{draft.preview}</pre>}
                <div className="flex flex-wrap items-center gap-2">
                  {size && !size.ok ? (
                    <>
                      <span className="text-xs text-[#F2B8B8]">Over the cap. Edit it down, or:</span>
                      {!shortened && <Btn tone="cl" disabled={!!busy} onClick={() => runDraft({ shortenOf: text })}>{busy === "shorten" ? "Shortening…" : "Shorten it (1 more AI call)"}</Btn>}
                      <Btn tone="human" disabled={!!busy || (mode === "new" && (nameTaken || !newFile.file))} onClick={() => save(true)}>{busy === "save" ? "Saving…" : "Save anyway"}</Btn>
                    </>
                  ) : (
                    <Btn tone="ok" disabled={!!busy || (mode === "new" && (nameTaken || !newFile.file))} onClick={() => save(false)}>{busy === "save" ? "Saving…" : mode === "update" ? "Update handoff" : "Save as new"}</Btn>
                  )}
                </div>
              </div>
            )}
          </>
        )}
        {err && <p className="rounded-lg bg-[#241414] p-2.5 text-xs text-[#F2B8B8]">{err}</p>}
      </div>
    </div>
  );
}
