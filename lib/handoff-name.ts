/** Pure name rules for handoff files. No Node imports, so the browser can use them too. */
import { HANDOFF_SLUG_MAX } from "./handoff-limits";

export class HandoffError extends Error {
  constructor(public code: "no_room_folder" | "bad_name" | "exists" | "missing" | "over_cap" | "unsafe_path", message: string) {
    super(message);
  }
}

/** handoff-<slug>.md, slug = lowercase letters/digits joined by single hyphens. */
export const HANDOFF_FILE_RE = /^handoff-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

/** Turn whatever the human typed into a safe file name. Throws HandoffError("bad_name") if nothing usable is left. */
export function handoffFileName(name: string): string {
  let s = String(name ?? "").trim().toLowerCase();
  s = s.replace(/\.md$/, "").replace(/^handoff-/, "");
  s = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  s = s.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (s.length > HANDOFF_SLUG_MAX) throw new HandoffError("bad_name", `Name is too long (${s.length} of ${HANDOFF_SLUG_MAX} characters after cleanup).`);
  if (!s) throw new HandoffError("bad_name", "Name needs at least one letter or number.");
  const file = `handoff-${s}.md`;
  if (!HANDOFF_FILE_RE.test(file)) throw new HandoffError("bad_name", "Name could not be made safe.");
  return file;
}


/** HTTP status for each HandoffError code. */
export const HANDOFF_ERROR_STATUS: Record<HandoffError["code"], number> = { no_room_folder: 409, bad_name: 400, exists: 409, missing: 404, over_cap: 413, unsafe_path: 400 };
