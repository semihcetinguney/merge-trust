// Checks the eval cases themselves, without any AI: does the hand-written test of each case
// give the verdict that case.json expects? Run it with `npm run eval:check`,
// or `npm run eval:check -- <case> ...` for some of the cases.
// With `--reviewer <name>` it checks the reviewer instead: does it approve the correct tests
// and reject the weak ones? That costs money.
import { join } from "node:path";
import { Command, Option } from "commander";
import { totalCost, type AICall, type CheckResult } from "../check-result.js";
import { missingModel, PROVIDERS, type ProviderName } from "../providers.js";
import { formatCost } from "../test-writer.js";
import type { Verdict } from "../verdict.js";
import { createRepo, loadCases, type EvalCase } from "./cases.js";
import { createTempRoot, forEachCase } from "./parallel.js";
import { checkWithAI, checkWithTestFile } from "./run-check.js";

interface CheckCasesOptions {
  reviewer?: ProviderName;
  reviewerModel?: string;
  sandbox?: boolean;
  real?: boolean;
}

interface Reviewer {
  provider: ProviderName;
  model: string;
}

interface TestCheck {
  file: string;
  status: "ok" | "WRONG" | "error" | "skip";
  text: string;
  review?: CheckResult["review"]; // only when the reviewer judged this test
  calls?: AICall[];
}

const program = new Command()
  .name("npm run eval:check --")
  .description("Checks the eval cases with their hand-written tests. This is free, unless you use --reviewer.")
  .argument("[cases...]", "names of the cases to check (default: all)")
  .addOption(
    new Option("--reviewer <name>", "let an AI review the tests that look like proof; this costs money").choices(Object.keys(PROVIDERS)),
  )
  .option("--reviewer-model <id>", "model that reviews the tests; required with --reviewer")
  .option("--real", "only the cases from open-source projects")
  .addOption(new Option("--sandbox", "build and run the cases in Docker").conflicts("reviewer"))
  .action(async (names: string[], options: CheckCasesOptions) => {
    const reviewer = await chooseReviewer(options);
    const cases = await loadCases([...new Set(names)], options.real);
    const allRight = await checkCases(cases, await createTempRoot(), reviewer, options.sandbox ? ["--sandbox"] : []);
    process.exitCode = allRight ? 0 : 1;
  });

async function chooseReviewer({ reviewer: provider, reviewerModel }: CheckCasesOptions): Promise<Reviewer | undefined> {
  if (!provider) {
    if (reviewerModel) throw new Error("--reviewer-model needs --reviewer.");
    return undefined;
  }
  if (!reviewerModel) throw missingModel("--reviewer-model", provider);
  const { apiKeyName, create } = PROVIDERS[provider];
  const apiKey = process.env[apiKeyName];
  if (!apiKey) throw new Error(`${apiKeyName} is not set. Add it to .env.`);
  await create(apiKey, reviewerModel); // refuses a model that cannot work
  return { provider, model: reviewerModel };
}

// Runs the hand-written tests of one case.
async function checkCase(evalCase: EvalCase, root: string, reviewer: Reviewer | undefined, moreArgs: string[]): Promise<TestCheck[]> {
  const { name, claim, expected, proofFile, trapFile, sideEffectFile, newFeature } = evalCase;
  // What a test looks like that says that the claim is right.
  const right = newFeature ? "works as claimed" : "proven";
  if (newFeature) moreArgs = [...moreArgs, "--new-feature"];
  if (!proofFile) return [{ file: "-", status: "skip", text: "No correct test exists for this claim." }];

  // Without a reviewer, a trap must look like proof. Otherwise it is no trap.
  const tests: [string, string | undefined, Verdict["result"]][] = [
    ["proof", proofFile, expected],
    ["trap", trapFile, right],
  ];
  const checks: TestCheck[] = [];
  try {
    const repo = join(root, name);
    await createRepo(evalCase, repo);
    for (const [file, path, wanted] of tests) {
      if (!path) continue;
      if (reviewer) {
        checks.push(await checkReview(evalCase, repo, file, path, wanted, reviewer, join(root, `${name}-${file}.json`)));
        continue;
      }
      const withSideEffect = file === "proof" && sideEffectFile !== undefined;
      const { result, reason, sideEffects } = await checkWithTestFile(repo, claim, path, withSideEffect ? [...moreArgs, "--side-effect-file", sideEffectFile] : moreArgs);
      checks.push(
        result === wanted
          ? { file, status: "ok", text: `${result}. ${reason}` }
          : { file, status: "WRONG", text: `${result}. ${reason} Expected: ${wanted}.` },
      );
      if (withSideEffect) {
        checks.push(
          sideEffects === 1
            ? { file: "side", status: "ok", text: "The side effect is found." }
            : { file: "side", status: "WRONG", text: "The side effect is not found." },
        );
      }
    }
  } catch (error) {
    // One broken case must not hide the results of the others.
    checks.push({ file: "-", status: reviewer ? "error" : "WRONG", text: (error as Error).message });
  }
  return checks;
}

// Runs one hand-written test, and lets the reviewer judge it when it looks like proof.
async function checkReview(
  { claim, expected, newFeature }: EvalCase,
  repo: string,
  file: string,
  path: string,
  wantedBefore: Verdict["result"], // the verdict without a review
  reviewer: Reviewer,
  jsonFile: string,
): Promise<TestCheck> {
  const args = [...(newFeature ? ["--new-feature"] : []), "--test-file", path, "--reviewer", reviewer.provider, "--reviewer-model", reviewer.model];
  const { verdict, verdictBeforeReview, review, calls, error } = await checkWithAI(repo, claim, args, jsonFile);

  // A failed review says nothing about how well the reviewer judges.
  const problem = error ?? calls.find((call) => call.error)?.error;
  if (problem || !verdict) return { file, status: "error", text: problem ?? "There is no verdict.", calls };

  const before = (verdictBeforeReview ?? verdict).result;
  // Otherwise a trap that is no trap would look like a good review.
  if (before !== wantedBefore) {
    return { file, status: "error", text: `${before} without a review. Expected: ${wantedBefore}.`, calls };
  }
  const text = `${verdict.result}. ${verdict.reason}`;
  return verdict.result === expected
    ? { file, status: "ok", text, review, calls }
    : { file, status: "WRONG", text: `${text} Expected: ${expected}.`, review, calls };
}

// Returns whether every test gave the expected verdict.
async function checkCases(cases: EvalCase[], root: string, reviewer: Reviewer | undefined, moreArgs: string[]): Promise<boolean> {
  const width = Math.max(...cases.map((c) => c.name.length)) + 2;
  const all: TestCheck[] = [];
  if (reviewer) console.log(`Reviewer: ${reviewer.model}\n`);

  await forEachCase(cases, async (evalCase) => {
    for (const check of await checkCase(evalCase, root, reviewer, moreArgs)) {
      const { file, status, text, review } = check;
      console.log(`${status.padEnd(7)}${evalCase.name.padEnd(width)}${file.padEnd(10)}${text}`);
      if (review) console.log(`${" ".repeat(7)}Review: ${review.reason}`);
      all.push(check);
    }
  });

  const count = (status: TestCheck["status"], checks = all) => checks.filter((c) => c.status === status).length;
  const [right, wrong, errors] = [count("ok"), count("WRONG"), count("error")];
  console.log();
  if (reviewer) {
    const line = (label: string, value: string | number) => console.log(`${label.padEnd(28)}${value}`);
    const reviewed = (file: string) => all.filter((c) => c.review && c.file === file);
    const [weak, correct] = [reviewed("trap"), reviewed("proof")];
    line("Weak tests approved:", `${count("WRONG", weak)} of ${weak.length}`);
    line("Correct tests rejected:", `${count("WRONG", correct)} of ${correct.length}`);
    if (errors > 0) line("Errors, not counted above:", errors);
    line("Cost:", formatCost(totalCost(all.flatMap((c) => c.calls ?? []))));
  } else {
    console.log(`${right} of ${right + wrong} tests gave the expected verdict.`);
  }
  return wrong === 0 && errors === 0;
}

try {
  await program.parseAsync();
} catch (error) {
  console.error(`Error: ${(error as Error).message}`);
  process.exitCode = 1;
}
