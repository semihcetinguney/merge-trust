import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema.js";
import { z } from "zod";
import { parseJson, UnusableAnswerError, type AIAnswer, type AIProvider, type AIRequest, type AITool, type Price, type ToolBox, type Usage } from "./provider.js";

// The most one answer may use, including the model's thinking. This also limits the cost.
const MAX_OUTPUT_TOKENS = 16_000;

// US dollars per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing
// on 2026-12-27. Used only to show the cost, so an unknown model still works.
// `cacheRead` is for input that the model already read in an earlier round of the same question, or as the shared start of an earlier question.
export const ANTHROPIC_PRICES: Record<string, Price & { cacheRead: number }> = {
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 }, // for prompts up to 100,000 tokens
};

// Storing input for the next round or question costs a quarter more than reading it once.
const CACHE_WRITE = 1.25;

// Haiku 5.5 costs 5 times as much for a longer prompt.
const LONG_PROMPT = { model: "claude-haiku-5-5", above: 100_000, factor: 5 };

export class AnthropicProvider implements AIProvider {
  readonly model: string;
  private readonly client: Anthropic;

  constructor(apiKey: string, model: string) {
    this.model = model;
    this.client = new Anthropic({ apiKey });
  }

  async ask<T>(request: AIRequest<T>): Promise<AIAnswer<T>> {
    const { toolBox } = request;
    const messages: Anthropic.MessageParam[] = [{ role: "user", content: contentOf(request) }];
    const usage: Usage = { model: this.model, inputTokens: 0, outputTokens: 0, costUsd: 0 };

    // Without tools, the first answer is the final one.
    for (let round = 1; ; round++) {
      let response: Anthropic.Message;
      try {
        response = await this.client.messages.create({
          model: this.model,
          max_tokens: MAX_OUTPUT_TOKENS,
          system: request.instructions,
          messages,
          output_config: { effort: "medium", format: zodOutputFormat(request.schema) },
          // Every round sends everything again. The cache makes that much cheaper. A single question would only cost more with it.
          ...(toolBox && { tools: toolBox.tools.map(describeTool), cache_control: { type: "ephemeral" as const } }),
        });
      } catch (error) {
        const message = explain(error, this.model);
        // The earlier rounds were paid for.
        if (round > 1) throw new UnusableAnswerError(message, usage);
        throw new Error(message, { cause: error });
      }
      addUsage(usage, this.model, response);

      if (toolBox && response.stop_reason === "tool_use") {
        // The last answers of the tools said that there are no more, and the model went on all the same.
        if (round > toolBox.maxRounds + 1) throw new UnusableAnswerError(`${this.model} kept searching and gave no answer.`, usage);
        // Everything goes back unchanged, also the model's thinking. The API checks that.
        messages.push({ role: "assistant", content: response.content });
        messages.push({ role: "user", content: await runTools(toolBox, response, round, usage.costUsd) });
        continue;
      }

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
}

// The shared start is kept for five minutes after its last use, so the next question with the same start is much cheaper.
function contentOf({ input, sharedInput }: AIRequest<unknown>): Anthropic.MessageParam["content"] {
  if (!sharedInput || sharedInput === input || !input.startsWith(sharedInput)) return input;
  return [
    { type: "text", text: sharedInput, cache_control: { type: "ephemeral" } },
    { type: "text", text: input.slice(sharedInput.length) },
  ];
}

function describeTool({ name, description, schema }: AITool): Anthropic.Tool {
  return { name, description, input_schema: transformJSONSchema(z.toJSONSchema(schema)) as Anthropic.Tool.InputSchema, strict: true };
}

// Every call needs an answer, also when the model may not search any more.
async function runTools(toolBox: ToolBox, response: Anthropic.Message, round: number, costUsd: number | undefined): Promise<Anthropic.ToolResultBlockParam[]> {
  const calls = response.content.filter((block) => block.type === "tool_use");
  const stop = round > toolBox.maxRounds ? "There are no more rounds." : toolBox.whyStop(costUsd);
  const results: Anthropic.ToolResultBlockParam[] = [];
  for (const { id, name, input } of calls) {
    const result = { type: "tool_result" as const, tool_use_id: id };
    if (stop) {
      results.push({ ...result, content: `${stop} Give your final answer now, without the tools.`, is_error: true });
      continue;
    }
    try {
      const tool = toolBox.tools.find((item) => item.name === name);
      if (!tool) throw new Error(`There is no tool called ${name}.`);
      results.push({ ...result, content: await tool.run(input) });
    } catch (error) {
      results.push({ ...result, content: (error as Error).message, is_error: true });
    }
  }
  return results;
}

function addUsage(total: Usage, model: string, { model: answeredBy, usage }: Anthropic.Message): void {
  const read = usage.cache_read_input_tokens ?? 0;
  const written = usage.cache_creation_input_tokens ?? 0;
  const input = usage.input_tokens + read + written; // input_tokens leaves out what went through the cache
  const price = ANTHROPIC_PRICES[model];
  const factor = model === LONG_PROMPT.model && input > LONG_PROMPT.above ? LONG_PROMPT.factor : 1;
  total.model = answeredBy;
  total.inputTokens += input;
  total.outputTokens += usage.output_tokens;
  total.costUsd =
    price &&
    total.costUsd! +
      (factor * ((usage.input_tokens + CACHE_WRITE * written) * price.input + read * price.cacheRead + usage.output_tokens * price.output)) / 1_000_000;
}

function explain(error: unknown, model: string): string {
  if (error instanceof Anthropic.AuthenticationError) return "Anthropic did not accept the API key.";
  if (error instanceof Anthropic.NotFoundError) return `Anthropic has no model called "${model}".`;
  if (error instanceof Anthropic.RateLimitError) return "Anthropic's rate limit was reached. Try again later.";
  if (error instanceof Anthropic.APIConnectionError) return `Could not reach Anthropic: ${error.message}`;
  return `The call to Anthropic failed: ${(error as Error).message}`;
}
