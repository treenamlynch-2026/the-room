import type { AgentId } from "./types";

/**
 * Who is in the room. Display names are each installer's own choice, set in .env.local
 * (OPENAI_AGENT_NAME, ANTHROPIC_AGENT_NAME, HUMAN_NAME). Add an AI here and it gets its own folder in the Room folder.
 */
export const AGENT_NAME: Record<AgentId, string> = {
  chatgpt: process.env.OPENAI_AGENT_NAME || "GPT",
  claude: process.env.ANTHROPIC_AGENT_NAME || "Claude",
};
export const AGENT_IDS = Object.keys(AGENT_NAME) as AgentId[];
export const HUMAN_NAME = () => process.env.HUMAN_NAME || "Human";
