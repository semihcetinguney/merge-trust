#!/usr/bin/env node
import { resolve } from "node:path";
import { Command } from "commander";
import { git } from "./git.js";
import { withWorktrees, type Checkout } from "./worktrees.js";

interface CheckOptions {
  repo: string;
  base: string;
  head: string;
  claim: string;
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
  .action(async (options: CheckOptions) => {
    const repo = await findRepoRoot(options.repo);
    console.log(`Repo:  ${repo}`);
    console.log(`Claim: ${options.claim}`);

    await withWorktrees(repo, { base: options.base, head: options.head }, async (base, head) => {
      await describe(base);
      await describe(head);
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
  const label = `${checkout.name[0].toUpperCase()}${checkout.name.slice(1)}:`.padEnd(6);
  console.log(`${label} ${checkout.ref} = ${checkout.sha.slice(0, 7)} ${subject}`);
  console.log(`       ${checkout.dir}`);
}

try {
  await program.parseAsync();
} catch (error) {
  console.error(`Error: ${(error as Error).message}`);
  process.exitCode = 1;
}
