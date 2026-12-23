import { GoogleGenAI, type Interactions } from "@google/genai";
import { z } from "zod";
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

// The most one answer may use, including the model's thinking. This also limits the cost.
const MAX_OUTPUT_TOKENS = 25_000;

// US dollars per million tokens, from https://aistudio.google.com/docs/pricing on 2026-12-23.
// Used only to show the cost, so an unknown model still works.
// These are the prices for a paid key. A free key looks the same, so its cost is shown too high.
export const GEMINI_PRICES: Prices = {
  "gemini-4-carbon": { input: 4, output: 20 },
  "gemini-4-neon": { input: 3, output: 15 },
  "gemini-helium": { input: 1.5, output: 7.5 },
  "gemini-4-hydrogen": { input: 1.5, output: 7.5 },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
};

export class GeminiProvider implements AIProvider {
  readonly model: string;
  private readonly client: GoogleGenAI;

  constructor(apiKey: string, model: string) {
    this.model = model;
    // Without `vertexai: false`, an environment variable could send the code to Google Cloud instead.
    this.client = new GoogleGenAI({ apiKey, vertexai: false });
  }

  async ask<T>(request: AIRequest<T>): Promise<AIAnswer<T>> {
    let response: Interactions.Interaction;
    try {
      response = await this.client.interactions.create({
        model: this.model,
        system_instruction: request.instructions,
        input: request.input,
        generation_config: { max_output_tokens: MAX_OUTPUT_TOKENS, thinking_level: "medium" },
        response_format: { type: "text", mime_type: "application/json", schema: z.toJSONSchema(request.schema) },
        store: false, // do not keep the request and answer at Google for later retrieval
      });
    } catch (error) {
      throw new Error(explain(error, this.model), { cause: error });
    }

    const inputTokens = response.usage?.total_input_tokens ?? 0;
    // Google counts thinking separately, but charges it as output.
    const outputTokens = (response.usage?.total_output_tokens ?? 0) + (response.usage?.total_thought_tokens ?? 0);
    const usage: Usage = {
      model: response.model ?? this.model,
      inputTokens,
      outputTokens,
      costUsd: calculateCost(GEMINI_PRICES, this.model, inputTokens, outputTokens),
    };

    // Any other status means the answer is cut off, blocked or failed.
    if (response.status !== "completed") {
      const reason = response.errors?.[0]?.message ?? response.status;
      throw new UnusableAnswerError(`${this.model} gave no usable answer (${reason}).`, usage);
    }
    if (!response.output_text) {
      throw new UnusableAnswerError(`${this.model} gave no usable answer (no text).`, usage);
    }

    const checked = request.schema.safeParse(parseJson(response.output_text));
    if (!checked.success) {
      throw new UnusableAnswerError(`${this.model} answered in the wrong structure:\n${checked.error.message}`, usage);
    }

    return { value: checked.data, ...usage };
  }
}

// The package does not export the error classes of this API, so this looks at the HTTP status.
function explain(error: unknown, model: string): string {
  const { status, message } = error as Error & { status?: number };
  // Google can report a wrong key as a bad request too.
  if (status === 401 || (status === 400 && /api key/i.test(message))) return "Google did not accept the API key.";
  if (status === 403) return `Google does not allow this API key to use "${model}": ${message}`;
  if (status === 404) return `Google has no model called "${model}", or your account cannot use it.`;
  if (status === 429) {
    return `Google's rate limit was reached, or your key may not use "${model}" for free. Try again later, or see your limits in Google AI Studio.`;
  }
  if (status === undefined) return `Could not reach Google: ${message}`;
  return `The call to Google failed: ${message}`;
}
