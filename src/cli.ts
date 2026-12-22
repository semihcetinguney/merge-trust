#!/usr/bin/env node
import { join, resolve } from "node:path";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { AnthropicProvider, DEFAULT_MODEL } from "./anthropic.js";
import { collectContext } from "./context.js";
import { runDotnetTests, type TestRun } from "./dotnet.js";
import { git } from "./git.js";
import { newTestName, readTestFile, runNewTest, type NewTest } from "./new-test.js";
import { formatNewTest, formatReport } from "./report.js";
import { buildPrompt, formatProposal, writeTest } from "./test-writer.js";
import { couldNotTest, EXIT_CODES, formatVerdict, judge, type Verdict } from "./verdict.js";
import { withWorktrees, type Checkout } from "./worktrees.js";

interface CheckOptions {
  repo: string;
  base: string;
  head: string;
  claim: string;
  timeout: number;
  testProject?: string;
  testFile?: string;
  model: string;
  dryRun?: boolean;
}

const program = new Command();

program
  .name("mergetrust")
  .description("Proves a claimed fix with a test that fails on the old code and passes on the new code.")
  // Throw instead of exiting, so that a wrong option gets our own exit code at the bottom of this file.
  .exitOverride();

program
  .command("check")
  .description("Check whether a change does what it claims")
  .requiredOption("--repo <path>", "folder of the Git repository to check")
  .requiredOption("--base <ref>", "old code: a commit, branch or tag from before the change")
  .option("--head <ref>", "new code: a commit, branch or tag with the change", "HEAD")
  .requiredOption("--claim <text>", "what the change is supposed to do")
  .option("--timeout <seconds>", "time limit for building and testing each version", parseSeconds, 600)
  .option("--test-project <path>", "test project for the new test, when there is more than one")
  .addOption(new Option("--test-file <path>", "use the test in this .cs file instead of asking the AI").conflicts("dryRun"))
  .option("--model <id>", "Claude model that writes the test", DEFAULT_MODEL)
  .option("--dry-run", "show what would be sent to the AI, without sending it")
  .action(async (options: CheckOptions) => {
    // Checked first, so a missing key is not noticed only after the builds.
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey && !options.dryRun && !options.testFile) {
      throw new Error("ANTHROPIC_API_KEY is not set. Set it, or use --dry-run or --test-file to run without the AI.");
    }
    const testFromFile = options.testFile ? await readTestFile(resolve(options.testFile)) : undefined;

    const repo = await findRepoRoot(options.repo);
    console.log(`Repo:  ${repo}`);

    // A dry run has no verdict.
    const verdict = await withWorktrees<Verdict | undefined>(repo, { base: options.base, head: options.head }, async (base, head) => {
      await describe(base);
      await describe(head);

      const collected = await collectContext(repo, base, head, options.testProject);

      // One after the other: two builds at once could get in each other's way.
      const baseRun = await runTests(base, options.timeout);
      const headRun = await runTests(head, options.timeout);

      // Printed before the AI call, so a failed call does not lose it.
      console.log();
      console.log(formatReport(options.claim, baseRun, headRun));
      console.log();

      // A new test needs both versions to build, so an AI call would be wasted money.
      if (!baseRun.built || !headRun.built) {
        return couldNotTest("Base and head must both build first.");
      }
      if ("reason" in collected) {
        return couldNotTest(`No test was written: ${collected.reason}`);
      }

      const { context } = collected;
      console.log(`Test project: ${context.testProject.path}`);
      let test: NewTest | null;
      if (testFromFile) {
        console.log(`Using the test in ${options.testFile}. Nothing is sent to the AI.`);
        test = testFromFile;
      } else {
        const prompt = buildPrompt(options.claim, context);
        if (options.dryRun || !apiKey) {
          console.log(`Dry run: nothing was sent. This would go to ${options.model}:`);
          console.log(`\n${prompt.instructions}\n\n${prompt.input}`);
          return undefined;
        }

        console.log(`Asking ${options.model} to write a test...`);
        const answer = await writeTest(new AnthropicProvider(apiKey, options.model), prompt);
        console.log();
        console.log(formatProposal(answer));
        test = answer.value.test;
      }
      if (!test) return couldNotTest("The AI wrote no test.");
      const testName = newTestName(test);

      console.log();
      console.log("Running the new test on base...");
      const newOnBase = await runNewTest(base, context.testProject.path, test, options.timeout);
      console.log("Running the new test on head...");
      const newOnHead = await runNewTest(head, context.testProject.path, test, options.timeout);
      console.log();
      console.log(formatNewTest(testName, newOnBase, newOnHead));
      return judge(newOnBase, newOnHead);
    });

    console.log();
    console.log("Temporary folders removed.");
    if (verdict) {
      console.log();
      console.log(formatVerdict(verdict));
      process.exitCode = EXIT_CODES[verdict.result];
    }
  });

// Accepts any folder inside a repository and returns the repository's top folder.
async function findRepoRoot(path: string): Promise<string> {
  const folder = resolve(path);
  try {
    return resolve(await git(folder, ["rev-parse", "--show-toplevel"]));
  } catch {
    throw new Error(`${folder} is not a Git repository`);
  }
}

async function runTests(checkout: Checkout, timeoutSeconds: number): Promise<TestRun> {
  console.log(`Building and testing ${checkout.name}...`);
  // Next to the checkout, inside the temporary folder, so the cleanup removes it too.
  const resultsDir = join(checkout.dir, "..", `${checkout.name}-results`);
  return runDotnetTests(checkout.dir, resultsDir, timeoutSeconds);
}

async function describe(checkout: Checkout): Promise<void> {
  const subject = await git(checkout.dir, ["log", "-1", "--format=%s"]);
  console.log(`${label(checkout)} ${checkout.ref} = ${checkout.sha.slice(0, 7)} ${subject}`);
  console.log(`       ${checkout.dir}`);
}

// "Base:" or "Head:", padded so the lines after it line up.
function label(checkout: Checkout): string {
  return `${checkout.name[0].toUpperCase()}${checkout.name.slice(1)}:`.padEnd(6);
}

function parseSeconds(value: string): number {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new InvalidArgumentError("must be a number of seconds above 0.");
  }
  return seconds;
}

try {
  await program.parseAsync();
} catch (error) {
  if (error instanceof CommanderError) {
    // Commander has already printed the message. Its exit code is 0 for --help.
    process.exitCode = error.exitCode === 0 ? 0 : EXIT_CODES["couldn't test"];
  } else {
    console.error(`Error: ${(error as Error).message}`);
    process.exitCode = EXIT_CODES["couldn't test"];
  }
}
