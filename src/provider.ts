import type { z } from "zod";

// One question for an AI model.
export interface AIRequest<T> {
  instructions: string; // how the model must do the job
  input: string; // what it must work on
  sharedInput?: string; // the start of `input`, when a later question has the same start; a provider can use that to make it cheaper
  schema: z.ZodType<T>; // the structure the answer must have
  toolBox?: ToolBox; // what the model may use before it answers; only for a provider with `canUseTools`
}

// Something that the model can ask for while it works on its answer.
export interface AITool {
  name: string;
  description: string;
  schema: z.ZodObject;
  run(input: unknown): Promise<string>; // checks the input itself
}

export interface ToolBox {
  tools: AITool[];
  maxRounds: number; // how often the model may use them; one round can hold several calls
  whyStop(costUsd: number | undefined): string | undefined; // asked after every round, with the cost so far
}

// What one answer used.
export interface Usage {
  model: string; // the model that answered
  inputTokens: number;
  outputTokens: number;
  costUsd: number | undefined; // undefined when the model's price is not known
}

export interface AIAnswer<T> extends Usage {
  value: T; // already checked against the schema
}

// The model answered, but the answer cannot be used. It was still paid for.
export class UnusableAnswerError extends Error {
  constructor(
    message: string,
    readonly usage: Usage,
  ) {
    super(`${message} The call still used ${usage.inputTokens} tokens in and ${usage.outputTokens} tokens out.`);
  }
}

// A company whose models can answer questions. This knows nothing about tests,
// so another provider can be added without touching the rest of the program.
export interface AIProvider {
  readonly model: string;
  ask<T>(request: AIRequest<T>): Promise<AIAnswer<T>>;
}

// US dollars per million tokens, for each model.
export type Prices = Record<string, Price>;

export interface Price {
  input: number;
  output: number;
}

// Returns undefined when the model's price is not known.
export function calculateCost(prices: Prices, model: string, inputTokens: number, outputTokens: number): number | undefined {
  const price = prices[model];
  return price && (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

// Returns undefined for invalid JSON, which the schema check then rejects.
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
