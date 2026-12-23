import { ANTHROPIC_PRICES, AnthropicProvider } from "./anthropic.js";
import { GEMINI_PRICES, GeminiProvider } from "./gemini.js";
import { OPENAI_PRICES, OpenAIProvider } from "./openai.js";
import { OPENROUTER_MODELS_PAGE, OpenRouterProvider } from "./openrouter.js";
import type { AIProvider, Prices } from "./provider.js";

export type ProviderName = "anthropic" | "openai" | "gemini" | "openrouter";

interface ProviderInfo {
  apiKeyName: string; // the environment variable that holds the API key
  prices?: Prices; // the models whose price is known; missing when the provider reports the cost itself
  create(apiKey: string, model: string): AIProvider | Promise<AIProvider>; // may refuse a model that cannot work
}

// Every AI provider that can be chosen. A new one needs only its own file and an entry here.
export const PROVIDERS: Record<ProviderName, ProviderInfo> = {
  anthropic: {
    apiKeyName: "ANTHROPIC_API_KEY",
    prices: ANTHROPIC_PRICES,
    create: (apiKey, model) => new AnthropicProvider(apiKey, model),
  },
  openai: {
    apiKeyName: "OPENAI_API_KEY",
    prices: OPENAI_PRICES,
    create: (apiKey, model) => new OpenAIProvider(apiKey, model),
  },
  gemini: {
    apiKeyName: "GEMINI_API_KEY",
    prices: GEMINI_PRICES,
    create: (apiKey, model) => new GeminiProvider(apiKey, model),
  },
  openrouter: {
    apiKeyName: "OPENROUTER_API_KEY",
    create: (apiKey, model) => OpenRouterProvider.create(apiKey, model),
  },
};

// There is no default model, so an error about a missing one must help the user choose.
export function missingModel(option: string, provider: ProviderName): Error {
  const { prices } = PROVIDERS[provider];
  if (!prices) return new Error(`Missing ${option}. Choose a model from ${OPENROUTER_MODELS_PAGE}`);
  return new Error(`Missing ${option}. Models of ${provider} with a known price: ${Object.keys(prices).join(", ")}.`);
}
