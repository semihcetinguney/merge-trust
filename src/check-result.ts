import { writeFile } from "node:fs/promises";
import type { SingleTestRun } from "./results.js";
import type { Language } from "./context.js";
import type { NewTest } from "./new-test.js";
import { UnusableAnswerError, type AIAnswer, type Usage } from "./provider.js";
import type { SideEffects } from "./side-effects.js";
import type { Verdict } from "./verdict.js";

// One call to an AI, also when it failed.
export interface AICall extends Usage {
  role: "claims" | "writer" | "reviewer" | "side effects" | "side effect reviewer";
  error?: string;
}

// One test that was written or read from a file, and how it ended on both versions.
export interface TestTry {
  test: NewTest | null; // null when the AI said that no test is possible
  explanation?: string; // the AI's own words
  base?: SingleTestRun["result"];
  head?: SingleTestRun["result"];
}

// How the check of one claim went.
export interface ClaimResult {
  claim: string;
  quote?: string; // the words of the author that the claim comes from, when the AI found it in the description
  verdict?: Verdict;
  verdictBeforeReview?: Verdict; // only when the reviewer was asked
  review?: { provesClaim: boolean; reason: string };
  tries: TestTry[];
}

// What --json saves. It has a verdict or an error, and neither while the check is still running.
export interface CheckResult extends ClaimResult {
  language?: Language; // missing when the check stopped before it was known
  // Only for a description with more than one claim. Then `claim` is the title, `verdict` is about all claims together,
  // and `tries` is empty, because every claim has its own.
  claims?: ClaimResult[];
  notChecked?: string[]; // claims above --max-claims
  sideEffects?: SideEffects; // only when they were asked for
  error?: string;
  calls: AICall[];
  searches?: string[]; // what the AI looked up in the repository; only with --search
}

export async function saveCheckResult(path: string, result: CheckResult): Promise<void> {
  try {
    await writeFile(path, `${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    throw new Error(`Could not write --json: ${(error as Error).message}`);
  }
}

// Waits for an answer and adds the call to `calls`, also when it fails.
export async function recordCall<T>(
  calls: AICall[],
  role: AICall["role"],
  model: string,
  answer: Promise<AIAnswer<T>>,
): Promise<AIAnswer<T>> {
  try {
    const { value, ...usage } = await answer;
    calls.push({ role, ...usage });
    return { value, ...usage };
  } catch (error) {
    // Without an answer the usage is not known. Most of those calls, such as one with a wrong key, are free.
    const usage = error instanceof UnusableAnswerError ? error.usage : { model, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    calls.push({ role, ...usage, error: (error as Error).message });
    throw error;
  }
}

// Undefined when one of the costs is not known.
export function totalCost(calls: AICall[]): number | undefined {
  return calls.reduce<number | undefined>(
    (total, { costUsd }) => (total === undefined || costUsd === undefined ? undefined : total + costUsd),
    0,
  );
}
