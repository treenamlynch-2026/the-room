import { json } from "@/lib/http";
import { probe, resetClients, seatKeys, type ProbeResult } from "@/lib/keys";
import { activeSeats } from "@/lib/settings";
import { running } from "@/lib/run";

export const dynamic = "force-dynamic";

/**
 * Re-initialize every AI's provider connection: drop cached clients, re-read .env.local, then probe each AI that is on.
 * body.abort = true also stops every in-flight reply (header Reset button); Retry calls it without abort.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  let aborted = 0;
  if (body.abort) for (const [, ac] of running) { ac.abort(); aborted++; }
  resetClients();
  console.log(`[room] ${new Date().toISOString()} provider clients reset${aborted ? `, ${aborted} reply(s) stopped` : ""}`);
  const skip: Record<string, ProbeResult> = Object.fromEntries(activeSeats().map((s) => [s.id, { ok: true, ms: 0 }]));
  const providers = process.env.MOCK_AGENTS === "1" || body.probe === false ? skip : await probe();
  return json({ ok: Object.values(providers).every((p) => p.ok), aborted, providers, keys: seatKeys() });
}
