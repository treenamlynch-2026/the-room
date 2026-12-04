/** An AI seat id (see lib/settings.ts), e.g. "claude", "grok". */
export type AgentId = string;
export type Author = "human" | AgentId | "system";
export type RoutingMode = "single" | "parallel" | "review" | "handoff";
export type MessageStatus = "queued" | "streaming" | "complete" | "error" | "stopped";

/**
 * Token usage for one reply (summed over tool rounds). `inputTokens` is ALL input, cached or not.
 * Optional fields exist only on replies saved after the token tracker was added; older replies are priced as uncached.
 */
export type Usage = {
  inputTokens: number;
  outputTokens: number;
  /** Input read from the prompt cache (Anthropic cache_read_input_tokens / OpenAI cached_tokens). */
  cacheReadTokens?: number;
  /** Input written to the prompt cache (Anthropic cache_creation_input_tokens). */
  cacheWriteTokens?: number;
  /** Largest single-call input this reply sent: how full the model's context window got. */
  contextTokens?: number;
};

export type Message = {
  id: string;
  projectId: string;
  author: Author;
  content: string;
  createdAt: string;
  replyToId?: string | null;
  /** requestedAgents = who replies. addressed = who was @mentioned (informational; never narrows requestedAgents). */
  routing?: { requestedAgents: AgentId[]; mode: RoutingMode; deep?: boolean; addressed?: AgentId[] } | null;
  status?: MessageStatus | null;
  model?: string | null;
  usage?: Usage | null;
  error?: string | null;
  approved?: boolean;
  approvedBy?: string | null;
};

export type CanonEntry = {
  id: string;
  projectId: string;
  title: string;
  body: string;
  priority: number; // 1 = highest
  source: string;
  pinned: boolean;
  active: boolean;
  createdAt: string;
};

export type Decision = {
  id: string;
  projectId: string;
  text: string;
  sourceMessageId?: string | null;
  /** Hidden from the Decisions list and left out of the AIs' context; can be restored. */
  archived: boolean;
  createdAt: string;
};

/** Task owners use the same ids as message authors. */
export type TaskOwner = "human" | AgentId;
export type TaskStatus = "todo" | "doing" | "blocked" | "done";
/** Valid task owners: "human" plus any seat id (checked against the seat list where tasks are saved). */
export const TASK_OWNER_RE = /^[a-z][a-z0-9-]{1,23}$/;
export const TASK_STATUSES: readonly TaskStatus[] = ["todo", "doing", "blocked", "done"];

export type Task = {
  id: string;
  projectId: string;
  title: string;
  notes: string;
  owner: TaskOwner;
  status: TaskStatus;
  sourceMessageId?: string | null;
  /** Who added it: "human", "chatgpt" or "claude". */
  createdBy?: string | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
};

export type FileKind = "text" | "image" | "pdf" | "video" | "other";

export type ProjectFile = {
  id: string;
  projectId: string;
  name: string;
  mime: string;
  size: number;
  kind: FileKind;
  /** Pinned project-wide: sent on every call. */
  inContext: boolean;
  /** Set when the file was attached to a specific message. */
  messageId?: string | null;
  /** Processing result, e.g. "12 frames + transcript". */
  note?: string | null;
  createdAt: string;
};

export type Project = {
  id: string;
  name: string;
  description?: string | null;
  status: "active" | "paused" | "archived";
  defaultRouting: "both" | "last-agent";
  conversationSummary?: string | null;
  summaryThroughId?: string | null;
  models: Record<AgentId, string>;
  deepModels: Record<AgentId, string>;
  createdAt: string;
  updatedAt: string;
};

export type ProjectState = {
  project: Project;
  messages: Message[];
  canon: CanonEntry[];
  decisions: Decision[];
  files: ProjectFile[];
  tasks: Task[];
};

/** Provider-neutral content. Adapters translate these into each provider's format. */
export type Part =
  | { type: "text"; text: string; cache?: boolean }
  | { type: "image"; mime: string; data: string; cache?: boolean } // base64
  | { type: "pdf"; name: string; data: string; cache?: boolean }; // base64

export type Turn = { role: "user" | "assistant"; content: string | Part[] };

/** Normalized request handed to an adapter. Context is already assembled by the backend. */
export type AgentRequest = {
  model: string;
  system: string;
  /**
   * Character index in `system` where the often-changing part (open tasks, summary, "older messages" line) starts.
   * `system.slice(0, i)` is stable and cacheable; `system.slice(i)` is not. Omitted when nothing volatile was added.
   */
  systemVolatileFrom?: number;
  /** Conversation turns from this agent's point of view. Other participants arrive as labeled user turns. */
  turns: Turn[];
  signal: AbortSignal;
  /** Set when folder tools may run for this reply (used for the tool-call log). */
  toolCtx?: ToolCtx;
  /** Per-reply limits from Options (already converted from dollars at this model's price). Undefined = no limit. */
  maxInputTokens?: number;
  maxOutputTokens?: number;
};

export type ToolCtx = { projectId: string; agent: AgentId; messageId: string };

export type AgentEvent =
  | { type: "delta"; text: string }
  | { type: "done"; usage?: Usage; model?: string }
  | { type: "error"; message: string; /** transient (network, 429, 5xx): the runner retries with backoff */ retryable?: boolean };

export interface AgentAdapter {
  id: AgentId;
  send(input: AgentRequest): AsyncIterable<AgentEvent>;
}

/** Server-sent events emitted to the browser while a turn streams. */
export type StreamEvent =
  | { type: "message"; message: Message }
  | { type: "delta"; id: string; text: string }
  | { type: "status"; id: string; status: MessageStatus; usage?: Usage | null; error?: string | null; model?: string | null }
  | { type: "end" };
