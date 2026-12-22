import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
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

// Sonnet wrote tests as good as Opus on the eval cases, for less money. See the results in README.md.
export const DEFAULT_ANTHROPIC_WRITER = "claude-sonnet-5-6";
// Only Opus has been measured as a reviewer.
export const DEFAULT_ANTHROPIC_REVIEWER = "claude-opus-5-6";

// The most one answer may use, including the model's thinking. This also limits the cost.
const MAX_OUTPUT_TOKENS = 16_000;

// US dollars per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing
// on 2026-12-22. Used only to show the cost, so an unknown model still works.
export const ANTHROPIC_PRICES: Prices = {
  "claude-opus-5-6": { input: 4, output: 20 },
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-sonnet-5-6": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 }, // for prompts up to 100,000 tokens
};

export class AnthropicProvider implements AIProvider {
  readonly model: string;
  private readonly client: Anthropic;

  constructor(apiKey: string, model: string) {
    this.model = model;
    this.client = new Anthropic({ apiKey });
  }

  async ask<T>(request: AIRequest<T>): Promise<AIAnswer<T>> {
    let response: Anthropic.Message;
    try {
      response = await this.client.messages.create({
        model: this.model,
        max_tokens: MAX_OUTPUT_TOKENS,
        system: request.instructions,
        messages: [{ role: "user", content: request.input }],
        output_config: { effort: "medium", format: zodOutputFormat(request.schema) },
      });
    } catch (error) {
      throw new Error(explain(error, this.model), { cause: error });
    }

    const { input_tokens: inputTokens, output_tokens: outputTokens } = response.usage;
    const usage: Usage = {
      model: response.model,
      inputTokens,
      outputTokens,
      costUsd: calculateCost(ANTHROPIC_PRICES, this.model, inputTokens, outputTokens),
    };

    // Any other reason means the answer is cut off, refused or does not fit the schema.
    if (response.stop_reason !== "end_turn") {
      throw new UnusableAnswerError(`${this.model} gave no usable answer (${response.stop_reason}).`, usage);
    }

    const text = response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("");
    const checked = request.schema.safeParse(parseJson(text));
    if (!checked.success) {
      throw new UnusableAnswerError(`${this.model} answered in the wrong structure:\n${checked.error.message}`, usage);
    }

    return { value: checked.data, ...usage };
  }
}

function explain(error: unknown, model: string): string {
  if (error instanceof Anthropic.AuthenticationError) return "Anthropic did not accept the API key.";
  if (error instanceof Anthropic.NotFoundError) return `Anthropic has no model called "${model}".`;
  if (error instanceof Anthropic.RateLimitError) return "Anthropic's rate limit was reached. Try again later.";
  if (error instanceof Anthropic.APIConnectionError) return `Could not reach Anthropic: ${error.message}`;
  return `The call to Anthropic failed: ${(error as Error).message}`;
}
