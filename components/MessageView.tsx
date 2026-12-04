"use client";
import { isValidElement, memo, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { AgentId, Message, ProjectFile } from "@/lib/types";
import { AGENT_LABEL, Btn, CopyBtn, Icon, NAME, accentOf, activeIds, isAI as isAIAuthor, seatOf, toneOf, fmtTime } from "./ui";

export type MsgActions = {
  approve: (m: Message) => void;
  saveDecision: (m: Message) => void;
  addCanon: (m: Message) => void;
  /** Ask other AIs (`to`) to review or implement this message. */
  askOther: (m: Message, kind: "review" | "implement", deep: boolean, to: AgentId[]) => void;
  sendBoth: (m: Message) => void;
  continueWith: (a: AgentId) => void;
  retry: (m: Message) => void;
  stop: (m: Message) => void;
};

function nodeText(n: ReactNode): string {
  if (typeof n === "string" || typeof n === "number") return String(n);
  if (Array.isArray(n)) return n.map(nodeText).join("");
  if (isValidElement(n)) return nodeText((n.props as { children?: ReactNode }).children);
  return "";
}

/** Fenced code block with its own "Copy code" button: copies only the code (no fences, no surrounding text). */
function CodeBlock({ children }: { children?: ReactNode }) {
  const first = Array.isArray(children) ? children[0] : children;
  const cls = isValidElement(first) ? String((first.props as { className?: string }).className || "") : "";
  const lang = /language-(\S+)/.exec(cls)?.[1] || "text";
  const code = nodeText(children).replace(/\n$/, "");
  return (
    <div className="codeblock">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] uppercase tracking-wider text-mute">{lang}</span>
        <CopyBtn label="Copy code" title="Copy only this code block (no fences, no surrounding text)" text={code} />
      </div>
      <pre>{children}</pre>
    </div>
  );
}

const MD_COMPONENTS = { pre: CodeBlock };

const Markdown = memo(function Markdown({ text }: { text: string }) {
  return <div className="md"><ReactMarkdown remarkPlugins={[remarkGfm]} components={MD_COMPONENTS}>{text}</ReactMarkdown></div>;
});

const JOB: Record<string, string> = { review: "reviewing", handoff: "implementing", parallel: "responding", single: "responding" };

function Attachments({ files }: { files?: ProjectFile[] }) {
  if (!files?.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {files.map((f) => (
        <a key={f.id} href={`/api/files/${f.id}`} target="_blank" rel="noreferrer"
          className="flex max-w-[220px] flex-col gap-1 overflow-hidden rounded-lg border border-line2 bg-card hover:border-human">
          {f.kind === "image" && <img src={`/api/files/${f.id}`} alt={f.name} className="h-28 w-full object-cover" />}
          <span className="truncate px-2 pb-1.5 pt-1 font-mono text-[11px] text-ink2">{f.name}{f.note && f.kind !== "image" ? ` · ${f.note}` : ""}</span>
        </a>
      ))}
    </div>
  );
}

export function MessageView({ m, a, flash, savedDecision, files, anchor = true }: { m: Message; a: MsgActions; flash?: boolean; savedDecision?: boolean; files?: ProjectFile[]; anchor?: boolean }) {
  const domId = anchor ? `m-${m.id}` : undefined;
  const ac = accentOf(m.author);
  const isAI = isAIAuthor(m.author);
  const [pick, setPick] = useState<string>("all");
  const live = m.status === "streaming" || m.status === "queued";
  const to = m.routing?.requestedAgents;
  const meta = isAI
    ? [fmtTime(m.createdAt), m.model, m.routing?.deep ? "deep" : null, m.routing?.mode, m.usage ? `${m.usage.inputTokens}→${m.usage.outputTokens} tok` : null]
    : [fmtTime(m.createdAt), to?.length ? `to ${to.length > 1 ? (to.length === 2 ? to.map((x) => AGENT_LABEL[x] ?? x).join(" & ") : `${to.length} AIs`) : AGENT_LABEL[to[0]] ?? to[0]}` : null,
       m.routing?.addressed?.length ? `addressed @${m.routing.addressed.map((x) => AGENT_LABEL[x]).join(" @")}` : null, m.routing?.deep ? "deep" : null];

  if (m.author === "system") {
    return (
      <div id={domId} className={`rounded-lg border border-line px-3 py-2 text-[13px] text-mute ${flash ? "ring-2 ring-human" : ""}`}>
        <span className="font-mono text-[11px] uppercase tracking-wider">Routed · {fmtTime(m.createdAt)}</span>
        <div>{m.content}</div>
        <Attachments files={files} />
      </div>
    );
  }

  return (
    <article id={domId} className={`flex gap-3.5 rounded-xl ${flash ? "ring-2 ring-human ring-offset-4 ring-offset-canvas" : ""}`}>
      <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[13px] font-bold ${ac.bg} ${ac.text}`}>{ac.letter}</div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2.5">
          <strong className={`text-sm ${ac.text}`}>{NAME[m.author] ?? m.author}</strong>
          <span className="font-mono text-[11px] text-[#8893A2]">{meta.filter(Boolean).join(" · ")}</span>
        </div>
        {isAI && !live && m.status !== "error" && (
          <span className={`mt-1 inline-block rounded-md px-1.5 py-0.5 font-mono text-[11px] ${m.approved ? "bg-[#10251F] text-gpt-l" : "bg-[#1F2A3A] text-[#B7D3FA]"}`}>
            {m.approved ? `approved${m.approvedBy ? ` by ${m.approvedBy}` : ""}` : "AI suggestion · not approved"}
          </span>
        )}
        <div className="mt-1.5 text-[15px] text-ink">
          {m.content ? <Markdown text={m.content} /> : live ? null : <span className="text-mute">(no content)</span>}
        </div>
        <Attachments files={files} />
        {live && (
          <div className="mt-2 flex items-center gap-3">
            <span className={`typing ${toneOf(m.author).typing}`} aria-label="Working"><span /><span /><span /></span>
            <span className="text-sm text-[#B4BDC9]">Working… {JOB[m.routing?.mode || "single"]}</span>
            <Btn onClick={() => a.stop(m)}>Stop</Btn>
          </div>
        )}
        {m.status === "error" && (
          <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-[#6B2A2A] bg-[#241414] px-3 py-2 text-sm text-[#F2B8B8]">
            <span className="min-w-0 flex-1">Failed: {m.error || "unknown error"}</span>
            <Btn onClick={() => a.retry(m)}>Retry</Btn>
          </div>
        )}
        {m.status === "stopped" && <div className="mt-1 font-mono text-[11px] text-mute">stopped</div>}
        {!live && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {isAI && (
              <Btn tone={m.approved ? "ok" : ""} onClick={() => a.approve(m)}>{Icon.thumb}{m.approved ? "Approved" : "Approve"}</Btn>
            )}
            <Btn tone={savedDecision ? "ok" : ""} onClick={() => a.saveDecision(m)}>{savedDecision ? "Saved ✓" : "Save as Decision"}</Btn>
            <Btn onClick={() => a.addCanon(m)}>Add to Canon</Btn>
            {isAI && (() => {
              const self = m.author as AgentId;
              const on = activeIds();
              const others = on.filter((x) => x !== self);
              // One other AI: buttons name it. Several: a picker chooses one of them or all of them.
              const to = others.length <= 1 || pick === "all" || !others.includes(pick) ? others : [pick];
              const who = to.length === 1 ? AGENT_LABEL[to[0]] : "the others";
              const t = to.length === 1 ? seatOf(to[0])?.tone ?? "" : "";
              const selfOn = on.includes(self);
              return (
                <>
                  <span className="mx-0.5 w-px self-stretch bg-line2" />
                  {others.length > 1 && (
                    <label className="inline-flex h-8 items-center gap-1 rounded-lg border border-line2 px-1.5 text-xs text-mute">Ask
                      <select value={others.includes(pick) ? pick : "all"} onChange={(e) => setPick(e.target.value)} className="bg-transparent text-ink outline-none">
                        <option value="all">all others</option>
                        {others.map((o) => <option key={o} value={o}>{AGENT_LABEL[o]}</option>)}
                      </select>
                    </label>
                  )}
                  {others.length > 0 && <>
                    <Btn tone={t} onClick={() => a.askOther(m, "review", false, to)}>Ask {who} to review</Btn>
                    <Btn tone={t} onClick={() => a.askOther(m, "review", true, to)} title={`Uses ${to.length === 1 ? `${who}’s` : "each one’s"} Deep model`}>Deep review</Btn>
                    <Btn tone={t} onClick={() => a.askOther(m, "implement", false, to)}>Ask {who} to implement</Btn>
                  </>}
                  {on.length > 1 && <Btn onClick={() => a.sendBoth(m)}>Send to {on.length === 2 ? "both" : "all"}</Btn>}
                  {selfOn && <Btn tone={seatOf(self)?.tone ?? ""} onClick={() => a.continueWith(self)}>Continue with {AGENT_LABEL[self]}</Btn>}
                  <span className="mx-0.5 w-px self-stretch bg-line2" />
                  {selfOn && <Btn onClick={() => a.retry(m)}>Retry</Btn>}
                </>
              );
            })()}
            <CopyBtn label="Copy message" text={m.content} title="Copy this whole message" />
          </div>
        )}
      </div>
    </article>
  );
}
