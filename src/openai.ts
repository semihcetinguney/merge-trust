import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import {
  calculateCost,
  parseJson,
  UnusableAnswerError,
  type AIAnswer,
  type AIProvider,
  type AIRequest,
  type Prices,
  type Usage,
} from "./provider.js";

export const DEFAULT_OPENAI_MODEL = "gpt-6.2-sol";

// The most one answer may use, including the model's reasoning. This also limits the cost.
// OpenAI advises to reserve at least 25,000: https://developers.openai.com/api/docs/guides/reasoning
const MAX_OUTPUT_TOKENS = 25_000;

// US dollars per million tokens, from https://developers.openai.com/api/docs/pricing
// on 2026-12-22, for prompts up to 272,000 tokens. Used only to show the cost, so an unknown model still works.
export const OPENAI_PRICES: Prices = {
  "gpt-6.3-astra": { input: 8, output: 40 },
  "gpt-6.2-sol": { input: 2, output: 10 },
  "gpt-6.1-terra": { input: 1, output: 5 },
  "gpt-6-luna": { input: 0.1, output: 0.5 },
};

export class OpenAIProvider implements AIProvider {
  readonly model: string;
  private readonly client: OpenAI;

  constructor(apiKey: string, model: string) {
    this.model = model;
    this.client = new OpenAI({ apiKey });
  }

  async ask<T>(request: AIRequest<T>): Promise<AIAnswer<T>> {
    let response: OpenAI.Responses.Response;
    try {
      // Not responses.parse(): that throws on a cut-off answer, which would hide the reason and the tokens used.
      response = await this.client.responses.create({
        model: this.model,
        max_output_tokens: MAX_OUTPUT_TOKENS,
        instructions: request.instructions,
        input: request.input,
        reasoning: { effort: "medium" },
        text: { format: zodTextFormat(request.schema, "answer") },
        store: false, // do not keep the answer at OpenAI for later retrieval
        // Without breakpoints this turns caching off. Storing a prompt costs extra, and no prompt is sent twice.
        // Older models do not have this option, so it is sent only to the models listed above.
        ...(this.model in OPENAI_PRICES && { prompt_cache_options: { mode: "explicit" as const } }),
      });
    } catch (error) {
      throw new Error(explain(error, this.model), { cause: error });
    }

    const inputTokens = response.usage?.input_tokens ?? 0;
    const outputTokens = response.usage?.output_tokens ?? 0;
    const usage: Usage = {
      model: response.model,
      inputTokens,
      outputTokens,
      costUsd: calculateCost(OPENAI_PRICES, this.model, inputTokens, outputTokens),
    };

    // Any other status means the answer is cut off or failed.
    if (response.status !== "completed") {
      const reason = response.incomplete_details?.reason ?? response.error?.message ?? response.status;
      throw new UnusableAnswerError(`${this.model} gave no usable answer (${reason}).`, usage);
    }
    // A refusal counts as completed, but holds no answer.
    const refused = response.output.some((item) => item.type === "message" && item.content.some((part) => part.type === "refusal"));
    if (refused) {
      throw new UnusableAnswerError(`${this.model} gave no usable answer (refusal).`, usage);
    }

    const checked = request.schema.safeParse(parseJson(response.output_text));
    if (!checked.success) {
      throw new UnusableAnswerError(`${this.model} answered in the wrong structure:\n${checked.error.message}`, usage);
    }

    return { value: checked.data, ...usage };
  }
}

function explain(error: unknown, model: string): string {
  if (error instanceof OpenAI.AuthenticationError) return "OpenAI did not accept the API key.";
  if (error instanceof OpenAI.NotFoundError) return `OpenAI has no model called "${model}", or your account cannot use it.`;
  // OpenAI reports an empty balance as a rate limit too, but waiting does not help then.
  if (error instanceof OpenAI.RateLimitError && error.code === "insufficient_quota") return "Your OpenAI account has no API credits left.";
  if (error instanceof OpenAI.RateLimitError) return "OpenAI's rate limit was reached. Try again later.";
  if (error instanceof OpenAI.APIConnectionError) return `Could not reach OpenAI: ${error.message}`;
  return `The call to OpenAI failed: ${(error as Error).message}`;
}
