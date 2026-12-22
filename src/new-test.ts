import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { runSingleTest, type SingleTestRun } from "./dotnet.js";
import type { TestProposal } from "./test-writer.js";
import type { Checkout } from "./worktrees.js";

export type NewTest = NonNullable<TestProposal["test"]>;

// Chosen here and not by the AI, so its answer cannot decide where a file is written.
const FILE_NAME = "MergeTrustGeneratedTest.cs";

// Reads a test from a .cs file, to use instead of asking the AI.
// A simple text search is enough, because the file must hold one class with one [Fact].
export async function readTestFile(path: string): Promise<NewTest> {
  let code: string;
  try {
    code = (await readFile(path, "utf8")).replace(/^\uFEFF/, "");
  } catch (error) {
    throw new Error(`Could not read --test-file: ${(error as Error).message}`);
  }

  // Comments could mention a class or a [Fact], so they are left out of the search.
  const source = code.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
  const classes = [...source.matchAll(/\bclass\s+(\w+)/g)];
  const facts = [...source.matchAll(/\[Fact\b/g)];
  const methods = [...source.matchAll(/\[Fact\b[^{;]*?\b(?:void|Task)\s+(\w+)\s*\(/g)];
  if (classes.length !== 1 || facts.length !== 1 || methods.length !== 1) {
    throw new Error(`--test-file must contain exactly one class with one [Fact] method: ${path}`);
  }
  return { className: classes[0][1], testName: methods[0][1], code };
}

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
