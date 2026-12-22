import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { runSingleTest, type SingleTestRun } from "./dotnet.js";
import type { TestProposal } from "./test-writer.js";
import type { Checkout } from "./worktrees.js";

export type NewTest = NonNullable<TestProposal["test"]>;

// Chosen here and not by the AI, so its answer cannot decide where a file is written.
const FILE_NAME = "MergeTrustGeneratedTest.cs";

// Returns Class.Method, which selects the test in dotnet.
// The names come from the AI, so anything that is not a plain C# name is refused.
export function newTestName(test: NewTest): string {
  for (const name of [test.className, test.testName]) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error(`The AI gave a name that is not a plain C# name: ${JSON.stringify(name)}`);
    }
  }
  return `${test.className}.${test.testName}`;
}

// Saves the test next to the test project's .csproj in one checkout, and runs only that test.
export async function runNewTest(
  checkout: Checkout,
  projectPath: string,
  test: NewTest,
  timeoutSeconds: number,
): Promise<SingleTestRun> {
  const file = join(checkout.dir, dirname(projectPath), FILE_NAME);
  try {
    await writeFile(file, test.code, { flag: "wx" }); // wx: fail when the file already exists
  } catch (error) {
    throw new Error(`Could not save the new test in ${checkout.name}: ${(error as Error).message}`);
  }

  // A folder of its own, because the results of the existing tests are in ${name}-results.
  const resultsDir = join(checkout.dir, "..", `${checkout.name}-new-test-results`);
  return runSingleTest(checkout.dir, projectPath, newTestName(test), resultsDir, timeoutSeconds);
}
