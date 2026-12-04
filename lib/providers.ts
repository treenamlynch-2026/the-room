/**
 * AI providers the Room can talk to. A provider = one company's API (one key). Seats (lib/seats.ts) pick a provider.
 *
 * To add a provider:
 *  - "openai-chat": any API that speaks OpenAI Chat Completions (xAI, Gemini, Mistral, DeepSeek, OpenRouter, a local
 *    server…). Add an entry here with its baseURL and key name, add its models to lib/pricing.ts. No adapter code.
 *  - anything else: add a new `kind` and an adapter in lib/agents/adapters.ts.
 * The swap guide in README.md ("Swap an AI in or out") walks through it.
 */
export type ProviderKind = "anthropic" | "openai-responses" | "openai-chat";

export type Provider = {
  id: string;
  label: string;
  kind: ProviderKind;
  /** Environment variable (in .env.local) that holds this provider's API key. */
  keyEnv: string;
  /** Only for openai-chat: the API's base URL. */
  baseURL?: string;
  /** Which ids from the provider's model list to offer in the dropdowns. */
  modelFilter?: RegExp;
  /** Where to get a key (shown in Options when the key is missing). */
  keyUrl: string;
};

export const PROVIDERS: Record<string, Provider> = {
  anthropic: { id: "anthropic", label: "Anthropic (Claude)", kind: "anthropic", keyEnv: "ANTHROPIC_API_KEY", keyUrl: "https://platform.claude.com/settings/keys" },
  openai: { id: "openai", label: "OpenAI (ChatGPT)", kind: "openai-responses", keyEnv: "OPENAI_API_KEY", modelFilter: /^(gpt|o\d)/, keyUrl: "https://platform.openai.com/api-keys" },
  xai: { id: "xai", label: "xAI (Grok)", kind: "openai-chat", keyEnv: "XAI_API_KEY", baseURL: process.env.XAI_BASE_URL || "https://api.x.ai/v1", modelFilter: /^grok/, keyUrl: "https://grok.com/dashboard/api-keys" },
  gemini: { id: "gemini", label: "Google (Gemini)", kind: "openai-chat", keyEnv: "GEMINI_API_KEY", baseURL: process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai/",
    modelFilter: /gemini-\d/, keyUrl: "https://aistudio.google.com/apikey" },
};

export const providerFor = (id: string): Provider | null => PROVIDERS[id] ?? null;
