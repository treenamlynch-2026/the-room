"use client";
import { useEffect, useState } from "react";
import { api } from "./api";
import { Btn } from "./ui";

export type FolderSettings = {
  readFolders: string[]; workspace: string | null; codeFolder: string;
  roomSubfolders: string[]; names: { code: string; room: string }; needsSetup: boolean;
};
type Listing = { path: string; parent: string | null; home: string; dirs: { name: string; path: string }[] };

/** Owner picks the folders the AIs may use. Nothing is hardcoded: the Room starts with only its own code folder. */
export function FoldersDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (s: FolderSettings) => void }) {
  const [s, setS] = useState<FolderSettings | null>(null);
  const [reads, setReads] = useState<string[]>([]);
  const [ws, setWs] = useState<string | null>(null);
  const [pick, setPick] = useState<null | "read" | "room">(null);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api<FolderSettings>("/api/settings/folders").then((d) => { setS(d); setReads(d.readFolders); setWs(d.workspace); }).catch((e) => setErr(String(e.message || e)));
  }, []);

  const save = async () => {
    setSaving(true); setErr("");
    try { const d = await api<FolderSettings>("/api/settings/folders", { method: "PUT", body: { readFolders: reads, workspace: ws } }); onSaved(d); onClose(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button aria-label="Close folders" className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div role="dialog" aria-label="Folders" className="relative flex max-h-[90vh] w-[min(640px,100%)] flex-col gap-4 overflow-y-auto rounded-xl border border-line2 bg-shell p-5 text-sm">
        <h2 className="text-base font-semibold">Folders the AIs can use</h2>
        {!s ? <p className="text-mute">{err || "Loading…"}</p> : (<>
          <section>
            <h3 className="font-medium">1. Room Code <span className="text-xs text-mute">(always on · read-only)</span></h3>
            <p className="mt-1 break-all font-mono text-xs text-mute">{s.codeFolder}</p>
            <p className="mt-1 text-xs text-mute">This app’s own code. Keys, conversations and build files are hidden from the AIs.</p>
          </section>

          <section>
            <h3 className="font-medium">2. Read-only folders <span className="text-xs text-mute">(look, never change)</span></h3>
            <p className="mt-1 text-xs text-mute">Canon, reference files, anything the AIs should be able to look at.</p>
            <ul className="mt-2 flex flex-col gap-1">
              {reads.length === 0 && <li className="text-xs text-mute">None yet.</li>}
              {reads.map((r) => (
                <li key={r} className="flex items-center gap-2 rounded-lg border border-line2 px-2 py-1">
                  <span className="min-w-0 flex-1 break-all font-mono text-xs">{r}{/^[A-Za-z]:\\?$|^\/$/.test(r) && <span className="ml-2 font-sans text-[#F2B8B8]">Whole drive: the AIs can look at almost everything on it. Keys, passwords and app data stay hidden.</span>}</span>
                  <Btn onClick={() => setReads(reads.filter((x) => x !== r))}>Remove</Btn>
                </li>
              ))}
            </ul>
            <div className="mt-2"><Btn tone="human" onClick={() => setPick("read")}>+ Add a read-only folder</Btn></div>
          </section>

          <section>
            <h3 className="font-medium">3. Room folder <span className="text-xs text-mute">(read and write · required)</span></h3>
            <p className="mt-1 text-xs text-mute">Where the Room keeps tracking and AI notes. Inside it the Room makes: {s.roomSubfolders.map((f) => <code key={f} className="mx-0.5">{f}</code>)}. Each AI writes only in its own folder and Shared; yours is read-only to them. New AIs get a folder automatically. Nothing can be deleted by the AIs.</p>
            <div className="mt-2 flex items-center gap-2 rounded-lg border border-line2 px-2 py-1">
              <span className={`min-w-0 flex-1 break-all font-mono text-xs ${ws ? "" : "text-[#F2B8B8]"}`}>{ws || "Not chosen yet"}</span>
              <Btn tone="human" onClick={() => setPick("room")}>{ws ? "Change" : "Choose"}</Btn>
            </div>
          </section>

          {err && <p className="text-xs text-[#F2B8B8]">{err}</p>}
          <div className="flex justify-end gap-2">
            <Btn onClick={onClose}>Cancel</Btn>
            <Btn tone="ok" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save"}</Btn>
          </div>
        </>)}

        {pick && (
          <FolderPicker
            title={pick === "room" ? "Choose the Room folder (read and write)" : "Add a read-only folder"}
            start={pick === "room" ? ws : reads[reads.length - 1]}
            allowCreate={pick === "room"}
            onCancel={() => setPick(null)}
            onPick={(p) => { if (pick === "room") setWs(p); else if (!reads.includes(p)) setReads([...reads, p]); setPick(null); }} />
        )}
      </div>
    </div>
  );
}

function FolderPicker({ title, start, allowCreate, onPick, onCancel }: {
  title: string; start?: string | null; allowCreate: boolean; onPick: (p: string) => void; onCancel: () => void;
}) {
  const [l, setL] = useState<Listing | null>(null);
  const [err, setErr] = useState("");
  const [newName, setNewName] = useState("");
  const [typed, setTyped] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const go = (p: string) => {
    setErr("");
    api<Listing>(`/api/settings/browse?path=${encodeURIComponent(p)}`)
      .then((d) => { setL(d); setTyped(d.path); })
      .catch((e) => setErr(String(e.message || e)));
  };
  /** Opens the computer's own folder window (Windows) through the local server, then lands the picker in the chosen folder. */
  const browse = async () => {
    setErr(""); setBrowsing(true);
    try {
      const r = await api<{ path: string }>("/api/settings/browse/native", { body: { start: l?.path || start || "" } });
      if (r.path) go(r.path);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBrowsing(false); }
  };
  useEffect(() => { go(start || ""); }, [start]); // eslint-disable-line react-hooks/exhaustive-deps
  const create = async () => {
    if (!l?.path || !newName.trim()) return;
    try { const r = await api<{ path: string }>("/api/settings/browse", { body: { path: l.path, name: newName.trim() } }); setNewName(""); go(r.path); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <div className="absolute inset-0 flex flex-col gap-3 rounded-xl bg-shell p-5">
      <h3 className="font-semibold">{title}</h3>
      <div className="flex flex-wrap items-center gap-2">
        <Btn disabled={l?.parent === null} onClick={() => go(l?.parent ?? "")}>↑ Up</Btn>
        <Btn onClick={() => go("")}>Drives</Btn>
        {l?.home && <Btn onClick={() => go(l.home)}>Home</Btn>}
        <Btn tone="human" disabled={browsing} onClick={browse}>{browsing ? "Waiting for the folder window…" : "Browse…"}</Btn>
      </div>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) go(typed.trim()); }}>
        <input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Folder path"
          placeholder="Paste a folder path, e.g. C:\Users\you\Documents"
          className="min-w-0 flex-1 rounded-lg border border-line2 bg-panel px-2 py-1 font-mono text-xs outline-none focus:border-human" />
        <Btn onClick={() => typed.trim() && go(typed.trim())} disabled={!typed.trim()}>Go</Btn>
      </form>
      <ul className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-line2">
        {!l && !err && <li className="px-3 py-2 text-xs text-mute">Loading…</li>}
        {l?.dirs.length === 0 && <li className="px-3 py-2 text-xs text-mute">No folders inside.</li>}
        {l?.dirs.map((d) => (
          <li key={d.path}><button onClick={() => go(d.path)} className="block w-full px-3 py-1.5 text-left hover:bg-[#1C2533]">📁 {d.name}</button></li>
        ))}
      </ul>
      {allowCreate && l?.path && (
        <div className="flex gap-2">
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New folder name"
            className="min-w-0 flex-1 rounded-lg border border-line2 bg-panel px-2 py-1 text-xs outline-none focus:border-human" />
          <Btn onClick={create} disabled={!newName.trim()}>Create here</Btn>
        </div>
      )}
      {err && <p className="text-xs text-[#F2B8B8]">{err}</p>}
      <div className="flex justify-end gap-2">
        <Btn onClick={onCancel}>Back</Btn>
        <Btn tone="ok" disabled={!l?.path} onClick={() => l?.path && onPick(l.path)}>Use this folder</Btn>
      </div>
    </div>
  );
}
