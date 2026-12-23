import { readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { SourceFile } from "./context.js";
import { runSingleTest, type SingleTestRun, type TestLocation } from "./dotnet.js";
import type { TestProposal } from "./test-writer.js";
import type { Checkout } from "./worktrees.js";

export type NewTest = NonNullable<TestProposal["test"]>;

// The project that the new test is added to: one of the repository, or our own.
export interface TestProject {
  file: SourceFile; // as shown to the AI
  locate(checkout: Checkout): TestLocation;
}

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

// The names come from the AI and end up in a dotnet command, so only plain C# names are accepted.
// Returns what is wrong, or undefined when both names are fine.
export function nameProblem(test: NewTest): string | undefined {
  const bad = [test.className, test.testName].find((name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name));
  return bad === undefined ? undefined : `The test has a name that is not a plain C# name: ${JSON.stringify(bad)}.`;
}

// Returns Class.Method, which selects the test in dotnet.
export function newTestName(test: NewTest): string {
  const problem = nameProblem(test);
  if (problem) throw new Error(problem);
  return `${test.className}.${test.testName}`;
}

// Saves the test next to the test project's .csproj in one checkout, and runs only that test.
// The file is removed afterwards, to make room for the next try.
export async function runNewTest(
  checkout: Checkout,
  project: TestProject,
  test: NewTest,
  tryNumber: number,
  timeoutSeconds: number,
): Promise<SingleTestRun> {
  const location = project.locate(checkout);
  const file = join(dirname(resolve(checkout.dir, location.path)), FILE_NAME);
  try {
    await writeFile(file, test.code, { flag: "wx" }); // wx: fail when the file already exists
  } catch (error) {
    throw new Error(`Could not save the new test in ${checkout.name}: ${(error as Error).message}`);
  }

  // A new folder for every try, so that a result of an earlier test is never read again.
  const resultsDir = join(checkout.dir, "..", `${checkout.name}-new-test-results-${tryNumber}`);
  try {
    return await runSingleTest(checkout.dir, location, newTestName(test), resultsDir, timeoutSeconds);
  } finally {
    await rm(file, { force: true });
  }
}
