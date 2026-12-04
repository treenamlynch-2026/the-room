import { json } from "@/lib/http";
import { probe, seatKeys } from "@/lib/keys";
import { running } from "@/lib/run";
import { listRoots } from "@/lib/tools/config";
import { diskBuildId, server } from "@/lib/server-info";

export const dynamic = "force-dynamic";

/** Liveness + build identity for the client's reconnect loop and new-build check. ?probe=1 also checks every AI that is on (free: lists models). */
export async function GET(req: Request) {
  const disk = diskBuildId();
  const body: Record<string, unknown> = {
    ok: true,
    buildId: server.buildId,
    stale: disk !== server.buildId, // .next was rebuilt under this process: it must be restarted
    diskBuildId: disk,
    pid: process.pid,
    startedAt: server.startedAt,
    running: running.size,
    mock: process.env.MOCK_AGENTS === "1",
    tools: { folders: listRoots().map((r) => ({ name: r.name, kind: r.kind })) },
    keys: seatKeys(),
  };
  if (new URL(req.url).searchParams.get("probe") === "1" && process.env.MOCK_AGENTS !== "1") body.providers = await probe();
  return json(body);
}
