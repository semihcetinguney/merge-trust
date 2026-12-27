import { ANTHROPIC_PRICES, AnthropicProvider } from "./anthropic.js";
import { COPILOT_MODELS_PAGE, CopilotProvider } from "./copilot.js";
import { GEMINI_PRICES, GeminiProvider } from "./gemini.js";
import { OPENAI_PRICES, OpenAIProvider } from "./openai.js";
import { OPENROUTER_MODELS_PAGE, OpenRouterProvider } from "./openrouter.js";
import type { AIProvider, Prices } from "./provider.js";

export type ProviderName = "anthropic" | "openai" | "gemini" | "openrouter" | "copilot";

interface ProviderInfo {
  apiKeyName: string; // the environment variable that holds the API key
  prices?: Prices; // the models whose price is known; missing when the provider reports the cost itself
  canUseTools?: boolean; // true when its models can search the repository themselves
  modelsPage?: string; // where to choose a model when there is no price list
  create(apiKey: string, model: string): AIProvider | Promise<AIProvider>; // may refuse a model that cannot work
}

// Every AI provider that can be chosen. A new one needs only its own file and an entry here.
export const PROVIDERS: Record<ProviderName, ProviderInfo> = {
  anthropic: {
    apiKeyName: "ANTHROPIC_API_KEY",
    prices: ANTHROPIC_PRICES,
    canUseTools: true,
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
    modelsPage: OPENROUTER_MODELS_PAGE,
    create: (apiKey, model) => OpenRouterProvider.create(apiKey, model),
  },
  copilot: {
    apiKeyName: "COPILOT_GITHUB_TOKEN",
    modelsPage: COPILOT_MODELS_PAGE,
    create: (token, model) => CopilotProvider.create(token, model),
  },
};

// There is no default model, so an error about a missing one must help the user choose.
export function missingModel(option: string, provider: ProviderName): Error {
  const { prices, modelsPage } = PROVIDERS[provider];
  if (!prices) return new Error(`Missing ${option}. Choose a model from ${modelsPage}`);
  return new Error(`Missing ${option}. Models of ${provider} with a known price: ${Object.keys(prices).join(", ")}.`);
}
