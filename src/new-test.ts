import { readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { SourceFile } from "./context.js";
import { runSingleTest, type TestLocation } from "./dotnet.js";
import type { SingleTestRun } from "./results.js";
import type { TestProposal } from "./test-writer.js";
import type { Checkout } from "./worktrees.js";

export type NewTest = NonNullable<TestProposal["test"]>;

// The project that the new test is added to: one of the repository, or our own.
export interface TestProject {
  file: SourceFile; // as shown to the AI
  newFile(checkout: Checkout): string; // the full path where the new test is saved
  // Runs only the new test. `resultsDir` does not exist yet, so that no older report is read.
  run(checkout: Checkout, test: NewTest, resultsDir: string, timeoutSeconds: number): Promise<SingleTestRun>;
}

// Chosen here and not by the AI, so its answer cannot decide where a file is written.
const FILE_NAME = "MergeTrustGeneratedTest.cs";

// A test project for C#. `locate` finds its .csproj in a checkout.
export function csharpProject(file: SourceFile, locate: (checkout: Checkout) => TestLocation): TestProject {
  return {
    file,
    newFile: (checkout) => join(dirname(resolve(checkout.dir, locate(checkout).path)), FILE_NAME),
    run: (checkout, test, resultsDir, timeoutSeconds) =>
      runSingleTest(checkout.dir, locate(checkout), newTestName(test), resultsDir, timeoutSeconds),
  };
}

// Tests in TypeScript have no class.
export function isTypeScript(test: NewTest): boolean {
  return test.className === undefined;
}

// Reads a test from a .cs or TypeScript file, to use instead of asking the AI.
// A simple text search is enough, because the file must hold only one test.
export async function readTestFile(path: string): Promise<NewTest> {
  let code: string;
  try {
    code = (await readFile(path, "utf8")).replace(/^\uFEFF/, "");
  } catch (error) {
    throw new Error(`Could not read --test-file: ${(error as Error).message}`);
  }

  // Comments could mention a class or a [Fact], so they are left out of the search.
  const source = code.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
  if (/\.[cm]?tsx?$/i.test(path)) {
    const tests = [...source.matchAll(/(?<![.\w])(?:test|it)(?:\.\w+)*\s*\(\s*(?:(["'`])(.*?)\1)?/g)];
    if (tests.length !== 1 || !tests[0][2]) throw new Error(`--test-file must contain exactly one test(...) or it(...) with a name: ${path}`);
    return { testName: tests[0][2], code };
  }
  const classes = [...source.matchAll(/\bclass\s+(\w+)/g)];
  const facts = [...source.matchAll(/\[Fact\b/g)];
  const methods = [...source.matchAll(/\[Fact\b[^{;]*?\b(?:void|Task)\s+(\w+)\s*\(/g)];
  if (classes.length !== 1 || facts.length !== 1 || methods.length !== 1) {
    throw new Error(`--test-file must contain exactly one class with one [Fact] method: ${path}`);
  }
  return { className: classes[0][1], testName: methods[0][1], code };
}

// Returns why a test cannot be used, or undefined when it can be run.
export function testProblem(test: NewTest): string | undefined {
  if (test.className === undefined) {
    // These would hide that base does not have something that the test uses.
    const comment = test.code.match(/@ts-(ignore|expect-error|nocheck)\b/)?.[0];
    return comment && `The test turns off the type check with ${comment}.`;
  }
  // The names come from the AI and end up in a dotnet command, so only plain C# names are accepted.
  const bad = [test.className, test.testName].find((name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name));
  return bad === undefined ? undefined : `The test has a name that is not a plain C# name: ${JSON.stringify(bad)}.`;
}

// Returns Class.Method, which selects the test in dotnet. In TypeScript the test runs by its file, so there the name is only shown.
export function newTestName(test: NewTest): string {
  const problem = testProblem(test);
  if (problem) throw new Error(problem);
  return test.className === undefined ? test.testName : `${test.className}.${test.testName}`;
}

// Saves the test in one checkout, and runs only that test.
// The file is removed afterwards, to make room for the next try.
export async function runNewTest(
  checkout: Checkout,
  project: TestProject,
  test: NewTest,
  tryNumber: number,
  timeoutSeconds: number,
): Promise<SingleTestRun> {
  const file = project.newFile(checkout);
  try {
    await writeFile(file, test.code, { flag: "wx" }); // wx: fail when the file already exists
  } catch (error) {
    throw new Error(`Could not save the new test in ${checkout.name}: ${(error as Error).message}`);
  }

  // A new folder for every try, so that a result of an earlier test is never read again.
  const resultsDir = join(checkout.dir, "..", `${checkout.name}-new-test-results-${tryNumber}`);
  try {
    return await project.run(checkout, test, resultsDir, timeoutSeconds);
  } finally {
    await rm(file, { force: true });
  }
}
