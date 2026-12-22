#!/usr/bin/env node
import { join, resolve } from "node:path";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { collectContext } from "./context.js";
import { runDotnetTests, type TestRun } from "./dotnet.js";
import { git } from "./git.js";
import { newTestName, readTestFile, runNewTest } from "./new-test.js";
import { PROVIDERS, type ProviderName } from "./providers.js";
import { formatNewTest, formatReport } from "./report.js";
import { testClaim, type TrySteps } from "./retry.js";
import { buildPrompt, buildRetryPrompt, formatCost, formatFeedback, formatProposal, writeTest } from "./test-writer.js";
import { couldNotTest, EXIT_CODES, formatVerdict, type Verdict } from "./verdict.js";
import { withWorktrees, type Checkout } from "./worktrees.js";

interface CheckOptions {
  repo: string;
  base: string;
  head: string;
  claim: string;
  timeout: number;
  testProject?: string;
  testFile?: string[];
  provider: ProviderName;
  model?: string;
  retries: number;
  dryRun?: boolean;
}

// Every retry is another paid call.
const MAX_RETRIES = 3;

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
  .addOption(
    new Option("--test-file <path>", "use the test in this .cs file instead of asking the AI; repeat it to give a test for each retry")
      .argParser((value: string, previous: string[] | undefined) => [...(previous ?? []), value])
      .conflicts("dryRun"),
  )
  .addOption(
    new Option("--provider <name>", "company whose AI writes the test").choices(Object.keys(PROVIDERS)).default("anthropic"),
  )
  .option("--model <id>", `model that writes the test (default: ${defaultModels()})`)
  .option("--retries <number>", `how often to ask for a new test when one is unusable, 0 to ${MAX_RETRIES}`, parseRetries, MAX_RETRIES)
  .option("--dry-run", "show what would be sent to the AI, without sending it")
  .action(async (options: CheckOptions) => {
    // Checked first, so a missing key is not noticed only after the builds.
    const providerInfo = PROVIDERS[options.provider];
    const model = options.model ?? providerInfo.defaultModel;
    const apiKey = process.env[providerInfo.apiKeyName];
    if (!apiKey && !options.dryRun && !options.testFile) {
      throw new Error(`${providerInfo.apiKeyName} is not set. Set it, or use --dry-run or --test-file to run without the AI.`);
    }
    if (options.testFile && options.testFile.length > options.retries + 1) {
      throw new Error(`${options.testFile.length} test files are more than the ${options.retries + 1} tries that --retries allows.`);
    }
    const testsFromFiles = options.testFile && (await Promise.all(options.testFile.map((path) => readTestFile(resolve(path)))));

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
      const maxTries = testsFromFiles ? testsFromFiles.length : options.retries + 1;
      const checkoutDirs = [base.dir, head.dir];

      const run: TrySteps["run"] = async (tryNumber, test) => {
        console.log();
        console.log("Running the new test on base...");
        const onBase = await runNewTest(base, context.testProject.path, test, tryNumber, options.timeout);
        console.log("Running the new test on head...");
        const onHead = await runNewTest(head, context.testProject.path, test, tryNumber, options.timeout);
        console.log();
        console.log(formatNewTest(newTestName(test), onBase, onHead));
        return { base: onBase, head: onHead };
      };

      if (testsFromFiles) {
        console.log("Using --test-file. Nothing is sent to the AI.");
        return testClaim(maxTries, {
          run,
          write: async (tryNumber, failed) => {
            if (failed) {
              console.log();
              console.log(`${failed.problem} The AI would get this feedback:`);
              console.log(`\n${formatFeedback(failed, checkoutDirs)}`);
            }
            console.log();
            console.log(`Try ${tryNumber} of ${maxTries}: ${options.testFile![tryNumber - 1]}`);
            return testsFromFiles[tryNumber - 1];
          },
        });
      }

      const firstPrompt = buildPrompt(options.claim, context);
      if (options.dryRun || !apiKey) {
        console.log(`Dry run: nothing was sent. This would go to ${options.provider}, model ${model}:`);
        console.log(`\n${firstPrompt.instructions}\n\n${firstPrompt.input}`);
        return undefined;
      }

      const provider = providerInfo.create(apiKey, model);
      const costs: (number | undefined)[] = [];
      try {
        return await testClaim(maxTries, {
          run,
          write: async (tryNumber, failed) => {
            console.log();
            if (failed) console.log(failed.problem);
            console.log(`Try ${tryNumber} of ${maxTries}: asking ${model} to write a test...`);
            const prompt = failed ? buildRetryPrompt(firstPrompt, failed, checkoutDirs) : firstPrompt;
            const answer = await writeTest(provider, prompt);
            costs.push(answer.costUsd);
            console.log();
            console.log(formatProposal(answer));
            return answer.value.test;
          },
        });
      } finally {
        // Also shown when a later call fails, because the earlier ones were still paid for.
        if (costs.length > 1) {
          console.log();
          console.log(`Total for ${costs.length} answers: ${formatCost(sum(costs))}`);
        }
      }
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

// Such as "model-a for anthropic, model-b for openai".
function defaultModels(): string {
  return Object.entries(PROVIDERS)
    .map(([name, { defaultModel }]) => `${defaultModel} for ${name}`)
    .join(", ");
}

// Undefined when one of the costs is not known.
function sum(costs: (number | undefined)[]): number | undefined {
  return costs.reduce((total, cost) => (total === undefined || cost === undefined ? undefined : total + cost), 0);
}

function parseSeconds(value: string): number {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new InvalidArgumentError("must be a number of seconds above 0.");
  }
  return seconds;
}

function parseRetries(value: string): number {
  const retries = Number(value);
  if (value.trim() === "" || !Number.isInteger(retries) || retries < 0 || retries > MAX_RETRIES) {
    throw new InvalidArgumentError(`must be a whole number from 0 to ${MAX_RETRIES}.`);
  }
  return retries;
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
