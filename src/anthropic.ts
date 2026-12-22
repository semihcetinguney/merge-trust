import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { AIAnswer, AIProvider, AIRequest } from "./provider.js";

export const DEFAULT_MODEL = "claude-opus-5-6";

// The most one answer may use, including the model's thinking. This also limits the cost.
const MAX_OUTPUT_TOKENS = 16_000;

// US dollars per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing
// on 2026-12-22. Used only to show the cost, so an unknown model still works.
const PRICES: Record<string, { input: number; output: number }> = {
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
    const spent = `The call still used ${inputTokens} tokens in and ${outputTokens} tokens out.`;

    // Any other reason means the answer is cut off, refused or does not fit the schema.
    if (response.stop_reason !== "end_turn") {
      throw new Error(`${this.model} gave no usable answer (${response.stop_reason}). ${spent}`);
    }

    const text = response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("");
    const checked = request.schema.safeParse(parseJson(text));
    if (!checked.success) {
      throw new Error(`${this.model} answered in the wrong structure. ${spent}\n${checked.error.message}`);
    }

    return {
      value: checked.data,
      model: response.model,
      inputTokens,
      outputTokens,
      costUsd: cost(this.model, inputTokens, outputTokens),
    };
  }
}

// Returns undefined for invalid JSON, which the schema check then rejects.
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function cost(model: string, inputTokens: number, outputTokens: number): number | undefined {
  const price = PRICES[model];
  return price && (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

function explain(error: unknown, model: string): string {
  if (error instanceof Anthropic.AuthenticationError) return "Anthropic did not accept the API key.";
  if (error instanceof Anthropic.NotFoundError) return `Anthropic has no model called "${model}".`;
  if (error instanceof Anthropic.RateLimitError) return "Anthropic's rate limit was reached. Try again later.";
  if (error instanceof Anthropic.APIConnectionError) return `Could not reach Anthropic: ${error.message}`;
  return `The call to Anthropic failed: ${(error as Error).message}`;
}
