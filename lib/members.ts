import { activeSeats, allSeats } from "./settings";

/**
 * Who is in the room. The AIs (seats) are set in Options and saved in data/room.settings.json; see lib/settings.ts.
 * AGENT_NAME[id] is the display name of any seat, on or off (old messages keep their author's name).
 */
export const AGENT_NAME: Record<string, string> = new Proxy({} as Record<string, string>, {
  get: (_, id) => (typeof id === "string" ? allSeats().find((s) => s.id === id)?.name ?? id : undefined),
  has: (_, id) => typeof id === "string" && allSeats().some((s) => s.id === id),
  ownKeys: () => allSeats().map((s) => s.id),
  getOwnPropertyDescriptor: (_, id) => {
    const s = typeof id === "string" ? allSeats().find((x) => x.id === id) : undefined;
    return s ? { value: s.name, enumerable: true, configurable: true, writable: false } : undefined;
  },
});
/** Ids of the AIs currently in the room. */
export const agentIds = () => activeSeats().map((s) => s.id);
export const HUMAN_NAME = () => process.env.HUMAN_NAME || "Human";
