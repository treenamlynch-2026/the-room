import { bad, json } from "@/lib/http";
import { RANGES, usageTotal, type UsageRange } from "@/lib/usage";

export const dynamic = "force-dynamic";

/** Estimated spend across all projects. ?range=today|month|all (default today). */
export async function GET(req: Request) {
  const range = (new URL(req.url).searchParams.get("range") || "today") as UsageRange;
  if (!RANGES.includes(range)) return bad("range must be today, month or all");
  return json(usageTotal(range));
}
