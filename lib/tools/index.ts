import { logToolCall } from "../db";
import type { ToolCtx } from "../types";
import { toolsEnabled } from "./config";
import { FS_TOOLS, isToolError, type ToolDef } from "./fs-tools";

export { toolsEnabled };
export const TOOLS: ToolDef[] = FS_TOOLS;
export const MAX_TOOL_ROUNDS = () => Number(process.env.TOOL_MAX_ROUNDS) || 12;

/** Run one tool call: never throws, always logged (which AI, what tool, args, result). */
export async function runTool(name: string, args: unknown, ctx?: ToolCtx): Promise<{ ok: boolean; text: string }> {
  const t0 = Date.now();
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const tool = TOOLS.find((t) => t.name === name);
  let res: { ok: boolean; text: string };
  if (!tool) res = { ok: false, text: `Unknown tool: ${name}` };
  else {
    try { res = { ok: true, text: await tool.run(a, ctx) }; }
    catch (e) { res = { ok: false, text: isToolError(e) ? (e as Error).message : `Tool failed: ${e instanceof Error ? e.message : String(e)}` }; }
  }
  const ms = Date.now() - t0;
  console.log(`[room] ${new Date().toISOString()} tool ${ctx?.agent ?? "?"} ${name} ${JSON.stringify(a).slice(0, 200)} → ${res.ok ? "ok" : "ERR"} ${ms}ms`);
  try { logToolCall({ projectId: ctx?.projectId ?? null, messageId: ctx?.messageId ?? null, agent: ctx?.agent ?? "unknown", tool: name, args: JSON.stringify(a), ok: res.ok, result: res.text.slice(0, 2000), ms }); }
  catch (e) { console.error("[room] tool log failed", e); }
  return res;
}

/** One short visible line in the reply, so everyone in the room sees what was looked at. */
export const toolNote = (name: string, args: unknown) => {
  const p = args && typeof args === "object" && "path" in args ? ` “${String((args as { path: unknown }).path)}”` : "";
  return `\n\n*🔧 ${name}${p}*\n\n`;
};
