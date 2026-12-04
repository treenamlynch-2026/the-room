import { bad, json } from "@/lib/http";
import { keyInfo, resetClients } from "@/lib/keys";
import { sessionSpend } from "@/lib/limits";
import { PRICES } from "@/lib/pricing";
import { PROVIDERS } from "@/lib/providers";
import { TONES, getSettings, saveSettings } from "@/lib/settings";
import { ensureRoomFolders, loadConfig } from "@/lib/tools/config";

export const dynamic = "force-dynamic";

/**
 * Options screen: which AIs are in the room (seats) and the spending limits. Keys are never sent or accepted here:
 * the screen only says whether each provider's key is set in .env.local.
 */
export async function GET() {
  const s = getSettings();
  return json({
    seats: s.seats,
    limits: s.limits,
    session: sessionSpend(),
    tones: TONES,
    providers: Object.values(PROVIDERS).map((p) => ({ id: p.id, label: p.label, keyEnv: p.keyEnv, keyUrl: p.keyUrl, keySet: keyInfo(p.keyEnv).set })),
    prices: Object.fromEntries(Object.entries(PRICES).map(([id, p]) => [id, { provider: p.provider, input: p.input, output: p.output, label: p.label }])),
  });
}

/** body: { seats?, limits?, newSession?: true }. newSession restarts the session spend counter from now. */
export async function PUT(req: Request) {
  const body = await req.json().catch(() => ({}));
  try {
    const cur = getSettings();
    const limits = body.limits ?? cur.limits;
    if (body.newSession) limits.session = { ...limits.session, startedAt: new Date().toISOString() };
    else if (limits.session) limits.session.startedAt = cur.limits.session.startedAt; // only "Start a new session" moves it
    saveSettings({ seats: body.seats ?? cur.seats, limits });
    resetClients();
    const ws = loadConfig().workspace;
    if (ws) { try { ensureRoomFolders(ws); } catch {} } // a newly added AI gets its own folder
  } catch (e) {
    return bad(e instanceof Error ? e.message : String(e));
  }
  return GET();
}
