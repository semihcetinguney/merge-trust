import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import type { EvalCase } from "./cases.js";

// Each case has its own repository, so cases can run at the same time.
// Limited, because every one of them starts builds that use several processor cores.
export const CASES_AT_ONCE = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));

// Calls `work` for every case, for a few of them at the same time.
export async function forEachCase(cases: EvalCase[], work: (evalCase: EvalCase) => Promise<void>): Promise<void> {
  const waiting = [...cases];
  const worker = async () => {
    for (let evalCase = waiting.shift(); evalCase; evalCase = waiting.shift()) await work(evalCase);
  };
  await Promise.all(Array.from({ length: CASES_AT_ONCE }, worker));
}

// Creates a folder for the repositories of the cases, which is removed when the program ends.
export async function createTempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "mergetrust-evals-"));
  // Runs at every normal end of the program, and after the Ctrl+C handler below.
  process.on("exit", () => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  process.on("SIGINT", () => process.exit(130));
  return root;
}
