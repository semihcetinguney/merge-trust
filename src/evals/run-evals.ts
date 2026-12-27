// Runs the eval cases with an AI that writes the tests, and saves the results in evals/results.
// This costs money. Run it with `npm run eval`, or `npm run eval -- <case> ...` for some of the cases.
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Command, Option } from "commander";
import { totalCost, type CheckResult } from "../check-result.js";
import { parseDollars, requireKnownPrice } from "../cost-limit.js";
import { git } from "../git.js";
import { missingModel, PROVIDERS, type ProviderName } from "../providers.js";
import { formatCost, hidePersonalDetails } from "../test-writer.js";
import { createRepo, loadCases, type EvalCase } from "./cases.js";
import { CASES_AT_ONCE, createTempRoot, forEachCase } from "./parallel.js";
import { checkWithAI } from "./run-check.js";
import { formatScore, score, scoreSideEffects, type Score, type SideEffectScore } from "./score.js";

const ROOT_DIR = fileURLToPath(new URL("../../", import.meta.url));
const RESULTS_DIR = join(ROOT_DIR, "evals", "results");

interface EvalOptions {
  provider: ProviderName;
  model?: string;
  reviewer?: ProviderName;
  reviewerModel?: string;
  maxCost: number;
  sideEffects?: boolean;
  search?: boolean;
  real?: boolean;
}

interface ModelChoice {
  provider: ProviderName;
  model: string;
}

interface CaseResult extends CheckResult {
  name: string;
  expected: EvalCase["expected"];
  expectedSideEffect?: string; // what the fix broke, for a case that has one
  costUsd: number;
}

// The content of a results file.
interface EvalRun {
  startedAt: string;
  finishedAt?: string; // missing when the run was interrupted
  mergeTrustCommit: string;
  uncommittedChanges: boolean; // true when the commit alone does not tell which code ran
  writer: ModelChoice;
  reviewer?: ModelChoice;
  search: boolean; // whether the writer could search the repository
  maxCostUsd: number;
  costUsd: number;
  score: Score;
  scoreBeforeReview?: Score; // only with a reviewer: the same tests, judged without it
  sideEffectScore?: SideEffectScore; // only with --side-effects
  notRun: string[]; // cases that were not started, because the cost limit was reached
  cases: CaseResult[];
}

const program = new Command()
  .name("npm run eval --")
  .description("Runs the eval cases with an AI that writes the tests. This costs money.")
  .argument("[cases...]", "names of the cases to run (default: all)")
  .addOption(new Option("--provider <name>", "company whose AI writes the tests").choices(Object.keys(PROVIDERS)).makeOptionMandatory())
  .option("--model <id>", "model that writes the tests; required")
  .addOption(new Option("--reviewer <name>", "also let a second AI call check tests that look like proof").choices(Object.keys(PROVIDERS)))
  .option("--reviewer-model <id>", "model that reviews the tests; required with --reviewer")
  .option("--max-cost <dollars>", "start no new case once this much is spent", parseDollars, 1)
  .option("--side-effects", "also look for side effects after a proven claim (one or more extra calls)")
  .option("--search", "let the AI search the repository; compare the result with a run without it")
  .option("--real", "only the cases from open-source projects")
  .action(runEvals);

async function runEvals(names: string[], options: EvalOptions): Promise<void> {
  if (options.reviewerModel && !options.reviewer) throw new Error("--reviewer-model needs --reviewer.");
  if (options.search && !PROVIDERS[options.provider].canUseTools) throw new Error(`--search does not work with --provider ${options.provider} yet.`);
  const writer = await chooseModel(options.provider, options.model, "--model");
  const reviewer = options.reviewer && (await chooseModel(options.reviewer, options.reviewerModel, "--reviewer-model"));
  const cases = await loadCases([...new Set(names)], options.real);

  const run: EvalRun = {
    startedAt: new Date().toISOString(),
    mergeTrustCommit: await git(ROOT_DIR, ["rev-parse", "HEAD"]),
    // Earlier results do not change how MergeTrust works.
    uncommittedChanges: (await git(ROOT_DIR, ["status", "--porcelain", "--", ".", ":(exclude)evals/results"])) !== "",
    writer,
    reviewer,
    search: options.search === true,
    maxCostUsd: options.maxCost,
    costUsd: 0,
    score: score([]),
    notRun: [],
    cases: [],
  };
  await mkdir(RESULTS_DIR, { recursive: true });
  // Such as 2026-12-22T15-53-13_model-a.json. Windows does not allow colons in a file name,
  // and the slash in a model of OpenRouter would mean a folder.
  const file = join(RESULTS_DIR, `${run.startedAt.slice(0, 19).replaceAll(":", "-")}_${writer.model.replace(/[^\w.-]+/g, "-")}${options.search ? "_search" : ""}.json`);
  await writeFile(file, toJson(run), { flag: "wx" }); // noticed now, and not after the first paid case

  console.log(`Writer:   ${writer.model}`);
  console.log(`Reviewer: ${reviewer?.model ?? "none"}`);
  console.log(`Search:   ${options.search ? "yes" : "no"}`);
  console.log(`Cases:    ${cases.length}, up to ${CASES_AT_ONCE} at once`);
  console.log(`Limit:    $${options.maxCost}. Cases that are already running then still finish, so a run can cost more.`);
  console.log();

  const root = await createTempRoot();
  const width = Math.max(...cases.map((c) => c.name.length)) + 2;
  // One after the other, because two cases can end at the same time.
  let saving = Promise.resolve();

  await forEachCase(cases, async (evalCase) => {
    if (run.costUsd >= options.maxCost) {
      run.notRun.push(evalCase.name);
      return;
    }
    const result = await runCase(evalCase, root, writer, reviewer, [...(options.sideEffects ? ["--side-effects"] : []), ...(options.search ? ["--search"] : [])]);
    run.cases.push(result);
    run.costUsd += result.costUsd;
    updateScores(run);
    if (options.sideEffects) updateSideEffectScore(run);
    console.log(formatCase(result, width));
    for (const line of sideEffectLines(result)) console.log(`${" ".repeat(7)}${line}`);
    await (saving = saving.then(() => writeFile(file, toJson(run))));
  });

  run.finishedAt = new Date().toISOString();
  await writeFile(file, toJson(run));

  const errors = run.cases.filter((c) => c.error).length;
  console.log();
  console.log(formatScore(run.score, run.scoreBeforeReview));
  if (run.sideEffectScore) {
    const { found, withSideEffect, falseAlarms, withoutSideEffect } = run.sideEffectScore;
    console.log(`${"Side effects found:".padEnd(28)}${found} of ${withSideEffect}`);
    console.log(`${"Side effects that are not:".padEnd(28)}${falseAlarms} of ${withoutSideEffect}`);
  }
  if (errors > 0) console.log(`${"Errors, not counted above:".padEnd(28)}${errors}`);
  if (run.notRun.length > 0) console.log(`Not run, because the cost limit was reached: ${run.notRun.join(", ")}`);
  console.log(`${"Cost:".padEnd(28)}${formatCost(run.costUsd)}`);
  console.log();
  console.log(`Saved in ${relative(process.cwd(), file)}`);
  // Wrong verdicts are a result, not a failure of the run.
  if (errors > 0 || run.notRun.length > 0) process.exitCode = 1;
}

// Checked before anything runs: a model must be chosen, its key must be set, and the cost limit only works when the price is known.
async function chooseModel(provider: ProviderName, model: string | undefined, option: string): Promise<ModelChoice> {
  if (!model) throw missingModel(option, provider);
  const { apiKeyName, create } = PROVIDERS[provider];
  const apiKey = process.env[apiKeyName];
  if (!apiKey) throw new Error(`${apiKeyName} is not set. Add it to .env.`);
  requireKnownPrice(provider, model);
  await create(apiKey, model); // refuses a model that cannot work
  return { provider, model };
}

async function runCase(
  evalCase: EvalCase,
  root: string,
  writer: ModelChoice,
  reviewer: ModelChoice | undefined,
  moreArgs: string[],
): Promise<CaseResult> {
  const { name, claim, expected } = evalCase;
  let result: CheckResult;
  try {
    const repo = join(root, name);
    await createRepo(evalCase, repo);
    const args = ["--provider", writer.provider, "--model", writer.model, ...moreArgs];
    if (evalCase.description !== undefined) {
      const file = join(root, `${name}.txt`);
      await writeFile(file, evalCase.description);
      args.push("--description", file);
    }
    if (reviewer) args.push("--reviewer", reviewer.provider, "--reviewer-model", reviewer.model);
    result = await checkWithAI(repo, claim, args, join(root, `${name}.json`));
  } catch (error) {
    // One broken case must not stop the others.
    result = { claim, tries: [], calls: [], error: (error as Error).message };
  }

  // After a failed review the verdict is "couldn't test". Here that is an error, because the AI judged nothing.
  const error = result.error ?? result.calls.find((call) => call.error)?.error;
  // Results may be committed, so they must not hold the user's name.
  const hide = (text: string) => hidePersonalDetails(text, [root, tmpdir()]);
  return {
    name,
    expected,
    expectedSideEffect: evalCase.sideEffect,
    costUsd: totalCost(result.calls) ?? 0,
    ...result,
    calls: result.calls.map((call) => (call.error ? { ...call, error: hide(call.error) } : call)),
    ...(error && { error: hide(error) }),
  };
}

function updateScores(run: EvalRun): void {
  const judged = run.cases.flatMap(({ expected, verdict, verdictBeforeReview, error }) =>
    verdict && !error ? [{ expected, final: verdict.result, before: (verdictBeforeReview ?? verdict).result }] : [],
  );
  run.score = score(judged.map((c) => ({ expected: c.expected, actual: c.final })));
  if (run.reviewer) run.scoreBeforeReview = score(judged.map((c) => ({ expected: c.expected, actual: c.before })));
}

// Only searches that were finished count.
function updateSideEffectScore(run: EvalRun): void {
  const searched = run.cases.filter((c) => c.sideEffects && !c.sideEffects.problem);
  run.sideEffectScore = scoreSideEffects(
    searched.map((c) => ({ hasSideEffect: c.expectedSideEffect !== undefined, reported: c.sideEffects!.tries.some((item) => item.outcome === "found") })),
  );
}

function sideEffectLines({ sideEffects, expectedSideEffect }: CaseResult): string[] {
  const found = sideEffects?.tries.filter((item) => item.outcome === "found") ?? [];
  const lines = found.map(({ behaviour, test }) => `Side effect: ${behaviour ?? test.testName}`);
  return sideEffects && expectedSideEffect ? [...lines, `Expected:    ${expectedSideEffect}`] : lines;
}

function formatCase({ name, expected, verdict, error, costUsd }: CaseResult, width: number): string {
  const start = (status: string) => `${status.padEnd(7)}${name.padEnd(width)}$${costUsd.toFixed(4)}  `;
  if (error || !verdict) return `${start("error")}${error}`;
  const { result, reason } = verdict;
  return result === expected ? `${start("ok")}${result}. ${reason}` : `${start("WRONG")}${result}. ${reason} Expected: ${expected}.`;
}

function toJson(run: EvalRun): string {
  return `${JSON.stringify(run, null, 2)}\n`;
}

try {
  await program.parseAsync();
} catch (error) {
  console.error(`Error: ${(error as Error).message}`);
  process.exitCode = 1;
}
