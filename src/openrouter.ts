import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { parseJson, UnusableAnswerError, type AIAnswer, type AIProvider, type AIRequest, type Usage } from "./provider.js";

const BASE_URL = "https://openrouter.ai/api/v1";

// Shows only the models that can answer in a fixed structure.
export const OPENROUTER_MODELS_PAGE = "https://openrouter.ai/models?supported_parameters=structured_outputs";

// The most one answer may use, including the model's reasoning. This also limits the cost.
const MAX_OUTPUT_TOKENS = 25_000;

// The part of OpenRouter's model list that is used here: https://openrouter.ai/docs/api/api-reference/models/get-models
interface ModelInfo {
  id: string;
  supported_parameters: string[];
  endpoints?: string[]; // the parts of the API that accept this model
  top_provider?: { max_completion_tokens?: number | null };
  reasoning?: { supported_efforts?: string[] | null };
}

// What OpenRouter adds to the API of OpenAI.
interface OpenRouterOptions {
  provider: { require_parameters: boolean };
  reasoning?: { effort: "medium" };
}
interface OpenRouterUsage extends OpenAI.CompletionUsage {
  cost?: number; // US dollars
  is_byok?: boolean; // true when the user stored a key of the company itself at OpenRouter
  cost_details?: { upstream_inference_cost?: number | null };
}
interface OpenRouterError {
  message?: string;
  metadata?: { raw?: unknown };
}

// One API for models of many companies.
export class OpenRouterProvider implements AIProvider {
  readonly model: string;
  private readonly client: OpenAI;

  private constructor(
    apiKey: string,
    private readonly info: ModelInfo,
  ) {
    this.model = info.id;
    // Without the nulls, the package would also send the user's OpenAI settings from the environment.
    this.client = new OpenAI({ apiKey, baseURL: BASE_URL, adminAPIKey: null, organization: null, project: null });
  }

  // Looks the model up first, so that one that cannot work is refused before anything is built or paid.
  static async create(apiKey: string, model: string): Promise<OpenRouterProvider> {
    const info = (await readModels()).find(({ id }) => id === model);
    if (!info) throw new Error(`OpenRouter has no model called "${model}". Choose one from ${OPENROUTER_MODELS_PAGE}`);
    // Such as the ":batch" models, which answer hours later.
    if (info.endpoints && !info.endpoints.includes("/api/v1/chat/completions")) {
      throw new Error(`"${model}" cannot answer directly. Choose another model from ${OPENROUTER_MODELS_PAGE}`);
    }
    if (!info.supported_parameters.includes("structured_outputs")) {
      throw new Error(`"${model}" cannot answer in the fixed structure that MergeTrust needs. Choose one from ${OPENROUTER_MODELS_PAGE}`);
    }
    return new OpenRouterProvider(apiKey, info);
  }

  async ask<T>(request: AIRequest<T>): Promise<AIAnswer<T>> {
    const body: OpenAI.ChatCompletionCreateParamsNonStreaming & OpenRouterOptions = {
      model: this.model,
      messages: [
        { role: "system", content: request.instructions },
        { role: "user", content: request.input },
      ],
      response_format: zodResponseFormat(request.schema, "answer"),
      // Without this, a company that does not know the fixed structure would silently ignore it.
      provider: { require_parameters: true },
      ...this.outputLimit(),
      ...this.reasoning(),
    };

    // OpenRouter can also report an error in an answer with status 200.
    let response: OpenAI.ChatCompletion & { error?: OpenRouterError };
    try {
      response = await this.client.chat.completions.create(body);
    } catch (error) {
      throw new Error(explain(error, this.model), { cause: error });
    }
    const choice = response.choices?.[0] as (OpenAI.ChatCompletion.Choice & { error?: OpenRouterError }) | undefined;
    if (!choice) throw new Error(`The call to OpenRouter failed: ${describe(response.error)}`);

    const used = response.usage as OpenRouterUsage | undefined;
    const usage: Usage = {
      model: response.model ?? this.model,
      inputTokens: used?.prompt_tokens ?? 0,
      outputTokens: used?.completion_tokens ?? 0,
      costUsd: readCost(used),
    };

    // Any other reason means the answer is cut off, blocked or failed.
    if (choice.error || choice.finish_reason !== "stop") {
      const reason = choice.error ? describe(choice.error) : choice.finish_reason;
      throw new UnusableAnswerError(`${this.model} gave no usable answer (${reason}).`, usage);
    }
    if (choice.message.refusal) {
      throw new UnusableAnswerError(`${this.model} gave no usable answer (refusal).`, usage);
    }

    const checked = request.schema.safeParse(parseJson(choice.message.content ?? ""));
    if (!checked.success) {
      throw new UnusableAnswerError(`${this.model} answered in the wrong structure:\n${checked.error.message}`, usage);
    }

    return { value: checked.data, ...usage };
  }

  // With require_parameters, a parameter that the model does not know would rule out every company that offers it.
  private outputLimit(): { max_tokens?: number; max_completion_tokens?: number } {
    // The list shows the limit of only one company. When that is lower than ours, the model's own limits must do,
    // because ours could rule out every company.
    const limit = this.info.top_provider?.max_completion_tokens;
    if (limit && limit < MAX_OUTPUT_TOKENS) return {};
    if (this.info.supported_parameters.includes("max_tokens")) return { max_tokens: MAX_OUTPUT_TOKENS };
    if (this.info.supported_parameters.includes("max_completion_tokens")) return { max_completion_tokens: MAX_OUTPUT_TOKENS };
    return {};
  }

  // The same effort as for the other providers, or the model's own default when it does not have that level.
  private reasoning(): { reasoning?: { effort: "medium" } } {
    const efforts = this.info.reasoning?.supported_efforts;
    const supported = this.info.supported_parameters.includes("reasoning") && (!efforts || efforts.includes("medium"));
    return supported ? { reasoning: { effort: "medium" } } : {};
  }
}

// The list is public, so the key is not sent.
async function readModels(): Promise<ModelInfo[]> {
  try {
    const response = await fetch(`${BASE_URL}/models`, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    return ((await response.json()) as { data: ModelInfo[] }).data;
  } catch (error) {
    throw new Error(`Could not read OpenRouter's list of models: ${(error as Error).message}`, { cause: error });
  }
}

// OpenRouter reports what it charged, so no price list is needed.
function readCost(usage: OpenRouterUsage | undefined): number | undefined {
  if (usage?.cost === undefined) return undefined;
  // With the user's own key, OpenRouter charges only a fee. The company itself charges the rest.
  return usage.cost + (usage.is_byok ? (usage.cost_details?.upstream_inference_cost ?? 0) : 0);
}

// The message is often only "Provider returned error". Then `raw` holds what that company said.
function describe(error: OpenRouterError | undefined): string {
  const raw = error?.metadata?.raw;
  return `${error?.message ?? "no answer and no reason"}${typeof raw === "string" && raw ? ` (${raw.slice(0, 300)})` : ""}`;
}

function explain(error: unknown, model: string): string {
  if (error instanceof OpenAI.APIConnectionError) return `Could not reach OpenRouter: ${error.message}`;
  if (!(error instanceof OpenAI.APIError)) return `The call to OpenRouter failed: ${(error as Error).message}`;
  const body = error.error as OpenRouterError | undefined;
  const details = describe(body ?? error);
  if (error.status === 401) return "OpenRouter did not accept the API key.";
  if (error.status === 402) return `Your OpenRouter account or key has not enough credits: ${details}`;
  // The model exists, because create() found it.
  if (error.status === 404) return `OpenRouter found no company that can run "${model}" for this request. Your privacy settings can be the reason: ${details}`;
  if (error.status === 429) {
    // Only a limit at the company that runs the model comes with that company's own words.
    return body?.metadata?.raw
      ? `"${model}" is too busy at the company that runs it. Try again later, or choose another model: ${details}`
      : `You reached a limit of your OpenRouter account. Free models have a limit per minute and per day: ${details}`;
  }
  return `The call to OpenRouter failed: ${details}`;
}
