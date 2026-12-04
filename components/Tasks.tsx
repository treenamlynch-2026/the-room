"use client";
import { useState } from "react";
import { TASK_STATUSES, type ProjectState, type Task, type TaskOwner, type TaskStatus } from "@/lib/types";
import { api } from "./api";
import { Btn, Dot, OWNER_LABEL, accentOf, activeIds } from "./ui";

const input = "w-full rounded-lg border border-line2 bg-panel px-2.5 py-2 text-sm text-ink outline-none focus:border-human";
const label = "font-mono text-[11px] uppercase tracking-wider text-[#8893A2]";
export const STATUS_LABEL: Record<TaskStatus, string> = { todo: "To do", doing: "Doing", blocked: "Blocked", done: "Done" };
/** Display order of the groups in the rail. */
const GROUPS: TaskStatus[] = ["doing", "blocked", "todo", "done"];

export const isOpen = (t: Task) => !t.archived && t.status !== "done";
export const openTaskCount = (tasks: Task[]) => tasks.filter(isOpen).length;

function OwnerChip({ owner }: { owner: TaskOwner }) {
  return (
    <span className={`inline-flex max-w-full items-center gap-1 rounded-md bg-[#1F2A3A] px-1.5 py-0.5 text-[11px] font-medium ${accentOf(owner).text}`}>
      <Dot className={accentOf(owner).dot} /><span className="truncate">{OWNER_LABEL[owner] ?? owner}</span>
    </span>
  );
}

function OwnerPicker({ value, onChange }: { value: TaskOwner; onChange: (o: TaskOwner) => void }) {
  return (
    <div role="radiogroup" aria-label="Owner" className="flex flex-wrap gap-1">
      {Array.from(new Set(["human", ...activeIds(), value])).map((o) => (
        <button key={o} type="button" role="radio" aria-checked={value === o} onClick={() => onChange(o)}
          className={`inline-flex h-8 min-w-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium ${value === o ? "border-[#5B9BF0] bg-[#1F2A3A] text-ink" : "border-line2 text-[#B4BDC9] hover:bg-[#1C2533]"}`}>
          <Dot className={accentOf(o).dot} /><span className="truncate">{OWNER_LABEL[o] ?? o}</span>
        </button>
      ))}
    </div>
  );
}

export function TaskPanel({ state, reload }: { state: ProjectState; reload: () => Promise<void> }) {
  const pid = state.project.id;
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [owner, setOwner] = useState<TaskOwner>("human");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [doneOpen, setDoneOpen] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [err, setErr] = useState("");

  const run = async (fn: () => Promise<unknown>) => {
    setErr("");
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    await reload();
  };
  const patch = (id: string, p: Partial<Pick<Task, "title" | "notes" | "owner" | "status" | "archived">>) =>
    run(() => api(`/api/tasks/${id}`, { method: "PATCH", body: p }));
  const add = async () => {
    const t = title.trim();
    if (!t) return;
    await run(() => api(`/api/projects/${pid}/tasks`, { body: { title: t, owner } }));
    setTitle("");
  };
  const remove = (t: Task) => {
    if (!window.confirm(`Delete the task “${t.title}”? This can’t be undone.`)) return;
    if (expanded === t.id) setExpanded(null);
    run(() => api(`/api/tasks/${t.id}`, { method: "DELETE" }));
  };

  const live = state.tasks.filter((t) => !t.archived);
  const archived = state.tasks.filter((t) => t.archived);
  const open = openTaskCount(state.tasks);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-2 px-3">
        <span className={`${label} flex-1`}>Tasks <span className="text-mute">· {open} open</span></span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-1">
        {adding ? (
          <form onSubmit={(e) => { e.preventDefault(); add(); }} className="mb-3 flex flex-col gap-2 rounded-xl border border-[#2C4470] bg-card p-2.5">
            <label htmlFor="newtask" className="sr-only">Task title</label>
            <input id="newtask" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What needs doing?" className={input}
              onKeyDown={(e) => { if (e.key === "Escape") { setAdding(false); setTitle(""); } }} />
            <OwnerPicker value={owner} onChange={setOwner} />
            <div className="flex gap-1.5">
              <Btn tone="human" onClick={add} disabled={!title.trim()}>Add</Btn>
              <Btn onClick={() => { setAdding(false); setTitle(""); }}>Cancel</Btn>
            </div>
          </form>
        ) : (
          <button type="button" onClick={() => setAdding(true)}
            className="mb-2 min-h-10 w-full rounded-lg px-2.5 text-left text-sm font-medium text-human hover:bg-[#151C26]">+ Add task</button>
        )}

        {GROUPS.map((s) => {
          const items = live.filter((t) => t.status === s);
          if (!items.length && s !== "todo") return null;
          const isDone = s === "done";
          return (
            <section key={s} aria-label={STATUS_LABEL[s]} className="mb-3 flex flex-col gap-1.5">
              {isDone ? (
                <button type="button" aria-expanded={doneOpen} onClick={() => setDoneOpen((v) => !v)}
                  className={`${label} flex items-center gap-1.5 px-2 text-left hover:text-ink`}>
                  <span aria-hidden>{doneOpen ? "▾" : "▸"}</span>{STATUS_LABEL[s]} <span className="text-mute">{items.length}</span>
                </button>
              ) : (
                <h3 className={`${label} px-2`}>{STATUS_LABEL[s]} <span className="text-mute">{items.length}</span></h3>
              )}
              {!items.length && <p className="px-2 text-xs text-mute">Nothing to do yet.</p>}
              {(!isDone || doneOpen) && items.map((t) => (
                <TaskRow key={t.id} t={t} open={expanded === t.id} toggle={() => setExpanded(expanded === t.id ? null : t.id)}
                  onPatch={(p) => patch(t.id, p)} onClose={() => setExpanded(null)} />
              ))}
            </section>
          );
        })}

        {archived.length > 0 && (
          <div className="mb-2 flex flex-col gap-1.5">
            <button type="button" aria-expanded={showArchived} onClick={() => setShowArchived((v) => !v)}
              className={`${label} flex items-center gap-1.5 px-2 text-left hover:text-ink`}>
              <span aria-hidden>{showArchived ? "▾" : "▸"}</span>{showArchived ? "Hide archived" : "Show archived"} <span className="text-mute">{archived.length}</span>
            </button>
            {showArchived && archived.map((t) => (
              <div key={t.id} className="flex flex-col gap-1.5 rounded-xl border border-[#222C3A] bg-card p-2.5">
                <span className="line-clamp-2 break-words text-sm text-ink2 opacity-70">{t.title}</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="opacity-70"><OwnerChip owner={t.owner} /></span>
                  <span className="flex-1" />
                  <Btn className="h-7 px-2" onClick={() => patch(t.id, { archived: false })}>Restore</Btn>
                  <Btn className="h-7 px-2" onClick={() => remove(t)}>Delete</Btn>
                </div>
              </div>
            ))}
          </div>
        )}
        {err && <p className="px-2 text-xs text-[#F2B8B8]">{err}</p>}
      </div>
    </div>
  );
}

function TaskRow({ t, open, toggle, onPatch, onClose }: {
  t: Task; open: boolean; toggle: () => void;
  onPatch: (p: Partial<Pick<Task, "title" | "notes" | "owner" | "status" | "archived">>) => Promise<void>; onClose: () => void;
}) {
  const [f, setF] = useState({ title: t.title, notes: t.notes, owner: t.owner, status: t.status });
  const i = TASK_STATUSES.indexOf(t.status);
  const move = (d: -1 | 1) => onPatch({ status: TASK_STATUSES[i + d] });
  const startEdit = () => { setF({ title: t.title, notes: t.notes, owner: t.owner, status: t.status }); toggle(); };
  return (
    <div className={`flex flex-col gap-1.5 rounded-xl border bg-card p-2.5 ${open ? "border-[#2C4470]" : "border-[#222C3A] hover:border-line2"}`}>
      {open ? (
        <form onSubmit={(e) => { e.preventDefault(); if (f.title.trim()) onPatch(f).then(onClose); }} className="flex flex-col gap-2">
          <label className="text-xs text-mute">Title<input className={input} autoFocus value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
          <label className="text-xs text-mute">Notes<textarea className={`${input} min-h-16`} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
          <OwnerPicker value={f.owner} onChange={(o) => setF({ ...f, owner: o })} />
          <label className="text-xs text-mute">Status
            <select className={input} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as TaskStatus })}>
              {TASK_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select>
          </label>
          <div className="flex flex-wrap gap-1.5">
            <button type="submit" disabled={!f.title.trim()}
              className="inline-flex h-8 items-center rounded-lg border border-[#263C5E] px-2.5 text-xs font-medium text-human hover:bg-[#1C2533] disabled:opacity-40">Save</button>
            <Btn onClick={onClose}>Cancel</Btn>
            <span className="flex-1" />
            <Btn onClick={() => onPatch({ archived: true }).then(onClose)}>Archive</Btn>
          </div>
        </form>
      ) : (
        <button type="button" onClick={startEdit} aria-expanded={false} title="Click to edit" className="flex min-w-0 flex-col gap-1 text-left">
          <span className={`line-clamp-2 break-words text-sm ${t.status === "done" ? "text-mute line-through" : "text-ink"}`}>{t.title}</span>
          {t.notes && <span className="line-clamp-1 break-words text-xs text-mute">{t.notes}</span>}
        </button>
      )}
      {!open && <div className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 flex-1"><OwnerChip owner={t.owner} /></span>
        <span className="sr-only">Status: {STATUS_LABEL[t.status]}</span>
        <button type="button" aria-label={`Move to ${i > 0 ? STATUS_LABEL[TASK_STATUSES[i - 1]] : ""}`} title={i > 0 ? `Move to ${STATUS_LABEL[TASK_STATUSES[i - 1]]}` : undefined}
          disabled={i <= 0} onClick={() => move(-1)}
          className="flex h-7 w-7 items-center justify-center rounded-md border border-line2 text-[10px] text-ink2 hover:bg-[#1C2533] disabled:opacity-30">◀</button>
        <button type="button" aria-label={`Move to ${i < TASK_STATUSES.length - 1 ? STATUS_LABEL[TASK_STATUSES[i + 1]] : ""}`} title={i < TASK_STATUSES.length - 1 ? `Move to ${STATUS_LABEL[TASK_STATUSES[i + 1]]}` : undefined}
          disabled={i >= TASK_STATUSES.length - 1} onClick={() => move(1)}
          className="flex h-7 w-7 items-center justify-center rounded-md border border-line2 text-[10px] text-ink2 hover:bg-[#1C2533] disabled:opacity-30">▶</button>
      </div>}
    </div>
  );
}
