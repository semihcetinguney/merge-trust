import { ANTHROPIC_PRICES, AnthropicProvider, DEFAULT_ANTHROPIC_MODEL } from "./anthropic.js";
import { DEFAULT_OPENAI_MODEL, OPENAI_PRICES, OpenAIProvider } from "./openai.js";
import type { AIProvider, Prices } from "./provider.js";

export type ProviderName = "anthropic" | "openai";

interface ProviderInfo {
  apiKeyName: string; // the environment variable that holds the API key
  defaultModel: string;
  prices: Prices; // the models whose price is known
  create(apiKey: string, model: string): AIProvider;
}

// Every AI provider that can be chosen. A new one needs only its own file and an entry here.
export const PROVIDERS: Record<ProviderName, ProviderInfo> = {
  anthropic: {
    apiKeyName: "ANTHROPIC_API_KEY",
    defaultModel: DEFAULT_ANTHROPIC_MODEL,
    prices: ANTHROPIC_PRICES,
    create: (apiKey, model) => new AnthropicProvider(apiKey, model),
  },
  openai: {
    apiKeyName: "OPENAI_API_KEY",
    defaultModel: DEFAULT_OPENAI_MODEL,
    prices: OPENAI_PRICES,
    create: (apiKey, model) => new OpenAIProvider(apiKey, model),
  },
};
