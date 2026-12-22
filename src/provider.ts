import type { z } from "zod";

// One question for an AI model.
export interface AIRequest<T> {
  instructions: string; // how the model must do the job
  input: string; // what it must work on
  schema: z.ZodType<T>; // the structure the answer must have
}

export interface AIAnswer<T> {
  value: T; // already checked against the schema
  model: string; // the model that answered
  inputTokens: number;
  outputTokens: number;
  costUsd: number | undefined; // undefined when the model's price is not known
}

// A company whose models can answer questions. This knows nothing about tests,
// so another provider can be added without touching the rest of the program.
export interface AIProvider {
  readonly model: string;
  ask<T>(request: AIRequest<T>): Promise<AIAnswer<T>>;
}
