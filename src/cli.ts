#!/usr/bin/env node
import { resolve } from "node:path";
import { Command } from "commander";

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
  .action((options: CheckOptions) => {
    console.log(`Repo:  ${resolve(options.repo)}`);
    console.log(`Base:  ${options.base}`);
    console.log(`Head:  ${options.head}`);
    console.log(`Claim: ${options.claim}`);
  });

await program.parseAsync();
