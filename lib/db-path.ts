import path from "node:path";

/** ROOM_DATA_DIR lets a second instance (tests, MOCK_AGENTS) run against a scratch database instead of ./data. */
export const DATA_DIR = process.env.ROOM_DATA_DIR ? path.resolve(process.env.ROOM_DATA_DIR) : path.join(process.cwd(), "data");
