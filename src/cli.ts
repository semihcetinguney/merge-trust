#!/usr/bin/env node
import { join, resolve } from "node:path";
import { Command, InvalidArgumentError } from "commander";
import { runDotnetTests, type TestRun } from "./dotnet.js";
import { git } from "./git.js";
import { withWorktrees, type Checkout } from "./worktrees.js";

interface CheckOptions {
  repo: string;
  base: string;
  head: string;
  claim: string;
  timeout: number;
}

const program = new Command();

program
  .name("mergetrust")
  .description("Proves a claimed fix with a test that fails on the old code and passes on the new code.");

program
  .command("check")
  .description("Check whether a change does what it claims")
  .requiredOption("--repo <path>", "folder of the Git repository to check")
  .requiredOption("--base <ref>", "old code: a commit, branch or tag from before the change")
  .option("--head <ref>", "new code: a commit, branch or tag with the change", "HEAD")
  .requiredOption("--claim <text>", "what the change is supposed to do")
  .option("--timeout <seconds>", "time limit for each test run", parseSeconds, 600)
  .action(async (options: CheckOptions) => {
    const repo = await findRepoRoot(options.repo);
    console.log(`Repo:  ${repo}`);
    console.log(`Claim: ${options.claim}`);

    await withWorktrees(repo, { base: options.base, head: options.head }, async (base, head) => {
      await describe(base);
      await describe(head);

      // One after the other: two builds at once could get in each other's way.
      for (const checkout of [base, head]) {
        console.log(`Running tests in ${checkout.name}...`);
        // Next to the checkout, inside the temporary folder, so the cleanup removes it too.
        const resultsDir = join(checkout.dir, "..", `${checkout.name}-results`);
        const run = await runDotnetTests(checkout.dir, resultsDir, options.timeout);
        console.log(`${label(checkout)} ${summary(run)}`);
      }
    });

    console.log("Temporary folders removed.");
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

async function describe(checkout: Checkout): Promise<void> {
  const subject = await git(checkout.dir, ["log", "-1", "--format=%s"]);
  console.log(`${label(checkout)} ${checkout.ref} = ${checkout.sha.slice(0, 7)} ${subject}`);
  console.log(`       ${checkout.dir}`);
}

// "Base:" or "Head:", padded so the lines after it line up.
function label(checkout: Checkout): string {
  return `${checkout.name[0].toUpperCase()}${checkout.name.slice(1)}:`.padEnd(6);
}

function summary(run: TestRun): string {
  const skipped = run.skipped > 0 ? `, ${run.skipped} skipped` : "";
  return `${run.passed} passed, ${run.failed} failed${skipped} (${run.seconds.toFixed(1)}s)`;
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
  console.error(`Error: ${(error as Error).message}`);
  process.exitCode = 1;
}
