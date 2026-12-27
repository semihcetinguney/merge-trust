#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { recordCall, saveCheckResult, totalCost, type CheckResult } from "./check-result.js";
import { collectContext, type ChangeContext, type ContextResult, type Language } from "./context.js";
import { costLimitProblem, parseDollars, requireKnownPrice } from "./cost-limit.js";
import { buildCode, restoreProject } from "./dotnet.js";
import { git } from "./git.js";
import { csharpProject, languageOfFile, newTestName, readTestFile, runNewTest, testProblem, type NewTest, type TestProject } from "./new-test.js";
import { addOwnProject } from "./own-project.js";
import { installPackages } from "./packages.js";
import type { AIProvider } from "./provider.js";
import { missingModel, PROVIDERS, type ProviderName } from "./providers.js";
import { readPullRequest, withPullRequest } from "./pull-request.js";
import { installPython, preparePython } from "./python.js";
import { collectPythonContext, type PythonContext } from "./python-context.js";
import { formatNewTest, formatReport } from "./report.js";
import { NOT_THE_SAME, PROOF_RUNS, staysTheSame, testClaim, type TrySteps } from "./retry.js";
import { buildReviewPrompt, formatReview, reviewTest } from "./reviewer.js";
import { requireDocker, withSandboxes } from "./sandbox.js";
import {
  buildSideEffectPrompt,
  buildSideEffectReviewPrompt,
  findSideEffects,
  formatSideEffectReview,
  formatSideEffects,
  judgeSideEffect,
  MAX_SIDE_EFFECT_TESTS,
  reviewSideEffect,
  type SideEffectTry,
} from "./side-effects.js";
import { buildPrompt, buildRetryPrompt, formatCost, formatFeedback, formatProposal, formatUsage, writeTest } from "./test-writer.js";
import { FRAMEWORK_NAMES, prepareTypeScript } from "./typescript.js";
import { collectTypeScriptContext, type TypeScriptContext } from "./typescript-context.js";
import { applyReview, couldNotTest, EXIT_CODES, formatVerdict, type Verdict } from "./verdict.js";
import { localWorkspace, type Workspace } from "./workspace.js";
import { countUncommitted, findStart, withWorktrees, type Checkout } from "./worktrees.js";

interface CheckOptions {
  pr?: string;
  repo?: string;
  base?: string;
  head: string;
  claim?: string;
  timeout: number;
  testProject?: string;
  testFile?: string[];
  sideEffects?: boolean;
  sideEffectFile?: string[];
  provider?: ProviderName; // only missing when no test has to be written
  model?: string;
  reviewer?: ProviderName;
  reviewerModel?: string;
  sandbox?: boolean; // default: only with --pr
  retries: number;
  maxCost?: number;
  dryRun?: boolean;
  json?: string;
}

// Every retry is another paid call.
const MAX_RETRIES = 3;

// package.json is one folder up from both src and dist, and npm always includes it in the package.
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const program = new Command();

program
  .name("mergetrust")
  .description("Proves a claimed fix with a test that fails on the old code and passes on the new code.")
  .version(version, "-v, --version", "show the version of MergeTrust")
  // Throw instead of exiting, so that a wrong option gets our own exit code at the bottom of this file.
  .exitOverride();

program
  .command("check")
  .description("Check whether a change does what it claims")
  .addOption(
    new Option("--pr <url>", "GitHub pull request to check, instead of --repo, --base and --head").conflicts([
      "repo",
      "base",
      "head",
    ]),
  )
  .option("--repo <path>", "folder of the Git repository to check")
  .option("--base <ref>", "old code: a commit, branch or tag; the change is compared with the point where it branched off from this")
  .option("--head <ref>", "new code: a commit, branch or tag with the change", "HEAD")
  .option("--claim <text>", "what the change is supposed to do (default with --pr: the title of the pull request)")
  .option("--timeout <seconds>", "time limit for building each version, and for each run of the new test", parseSeconds, 600)
  .option("--sandbox", "build and run the code in Docker, where it cannot reach your files (default with --pr)")
  .option("--no-sandbox", "build and run the code directly on your computer, also with --pr")
  .option("--test-project <path>", "test project for the new test, when more than one fits: a .csproj, package.json or pyproject.toml file, or its folder")
  .addOption(
    new Option("--test-file <path>", "use the test in this .cs, .ts, .tsx or .py file instead of asking the AI; repeat it to give a test for each retry")
      .argParser((value: string, previous: string[] | undefined) => [...(previous ?? []), value])
      .conflicts("dryRun"),
  )
  .option("--side-effects", "after a proven claim, also ask the AI what else the change broke or altered (one more call)")
  .addOption(
    new Option("--side-effect-file <path>", `look for a side effect with the test in this file instead of asking the AI; repeat it for up to ${MAX_SIDE_EFFECT_TESTS} tests`)
      .argParser((value: string, previous: string[] | undefined) => [...(previous ?? []), value])
      .conflicts(["dryRun", "sideEffects"]),
  )
  .addOption(
    new Option("--provider <name>", "company whose AI writes the test; required without --test-file").choices(Object.keys(PROVIDERS)),
  )
  .option("--model <id>", "model that writes the test; required without --test-file")
  .addOption(
    // The same list as --provider, so every provider can also review.
    new Option("--reviewer <name>", "let a second AI call check a test that looks like proof (default: no review)").choices(
      Object.keys(PROVIDERS),
    ),
  )
  .option("--reviewer-model <id>", "model that reviews the test; required with --reviewer")
  .option("--retries <number>", `how often to ask for a new test when one is unusable, 0 to ${MAX_RETRIES}`, parseRetries, MAX_RETRIES)
  .option("--max-cost <dollars>", "start no new AI call once this much is spent (default: no limit)", parseDollars)
  .option("--dry-run", "show what would be sent to the AI, without sending it")
  .addOption(
    new Option("--json <path>", "also save the verdict, the tests and the cost of every AI call in this file").conflicts("dryRun"),
  )
  .action(async (options: CheckOptions) => {
    if (!options.pr) {
      const missing = (["repo", "base", "claim"] as const).filter((name) => options[name] === undefined);
      if (missing.length > 0) {
        throw new Error(`Missing ${missing.map((name) => `--${name}`).join(", ")}. Give --repo, --base and --claim, or a link with --pr.`);
      }
    }

    if (options.claim?.trim() === "") throw new Error("--claim is empty. Say what the change is supposed to do.");

    // Checked first, so a missing key or a wrong model is not noticed only after the builds.
    const writer = options.testFile && !options.sideEffects ? undefined : await chooseWriter(options);
    if (options.reviewerModel && !options.reviewer) {
      throw new Error("--reviewer-model needs --reviewer.");
    }
    if (options.reviewer && !options.reviewerModel) {
      throw missingModel("--reviewer-model", options.reviewer);
    }
    if (options.reviewer && options.maxCost !== undefined) requireKnownPrice(options.reviewer, options.reviewerModel!);
    const reviewer = options.reviewer && !options.dryRun ? await createReviewer(options.reviewer, options.reviewerModel!) : undefined;
    if (options.testFile && options.testFile.length > options.retries + 1) {
      throw new Error(`${options.testFile.length} test files are more than the ${options.retries + 1} tries that --retries allows.`);
    }
    const testsFromFiles = options.testFile && (await Promise.all(options.testFile.map((path) => readTestFile(resolve(path)))));
    if (options.sideEffectFile && options.sideEffectFile.length > MAX_SIDE_EFFECT_TESTS) {
      throw new Error(`Give --side-effect-file at most ${MAX_SIDE_EFFECT_TESTS} times.`);
    }
    const sideEffectsFromFiles = options.sideEffectFile && (await Promise.all(options.sideEffectFile.map((path) => readTestFile(resolve(path)))));

    const sandboxed = options.sandbox ?? options.pr !== undefined;
    if (sandboxed) await requireDocker();

    const pullRequest = options.pr ? await readPullRequest(options.pr) : undefined;
    // Without --pr, a missing claim was already refused above.
    const claim = options.claim ?? pullRequest!.title;

    const result: CheckResult = { claim, tries: [], calls: [] };
    // Also written before the check, so a wrong path is noticed before any money is spent.
    if (options.json) await saveCheckResult(options.json, result);

    // Does the whole check in the two workspaces. A dry run has no verdict.
    const checkClaim = async (base: Workspace, head: Workspace, prepare: (base: Workspace, head: Workspace) => Promise<PreparedCheck | Verdict>): Promise<Verdict | undefined> => {
      const prepared = await prepare(base, head);
      if ("result" in prepared) return prepared;
      const { testProject, context } = prepared;

      console.log(`Test project: ${testProject.file.path}`);
      if (context.typescript) console.log(`Test file:    ${context.typescript.testPath} (${FRAMEWORK_NAMES[context.typescript.framework]})`);
      if (context.python) console.log(`Test file:    ${context.python.testPath} (pytest)`);
      const maxTries = testsFromFiles ? testsFromFiles.length : options.retries + 1;
      // The parent folders hold our own test project.
      const checkoutDirs = [base, head].flatMap(({ dir, path }) => [dir, path.dirname(dir)]);

      let lastRun: { test: NewTest; baseFailure: string } | undefined;

      const runOnBoth = async (test: NewTest, name: string, runNumber: number) => {
        const runName = `${name}-run-${runNumber}`;
        if (runNumber > 1) {
          console.log(`Running it again, to see if the result stays the same (${runNumber} of ${PROOF_RUNS})...`);
          const onBase = await runNewTest(base, testProject, test, runName, options.timeout);
          const onHead = await runNewTest(head, testProject, test, runName, options.timeout);
          console.log(`  base ${onBase.result}, head ${onHead.result}`);
          return { base: onBase, head: onHead };
        }
        console.log();
        console.log("Running the new test on base...");
        const onBase = await runNewTest(base, testProject, test, runName, options.timeout);
        console.log("Running the new test on head...");
        const onHead = await runNewTest(head, testProject, test, runName, options.timeout);
        console.log();
        console.log(formatNewTest(newTestName(test), onBase, onHead));
        return { base: onBase, head: onHead };
      };

      const run: TrySteps["run"] = async (tryNumber, test, runNumber) => {
        const both = await runOnBoth(test, String(tryNumber), runNumber);
        if (runNumber === 1) {
          lastRun = { test, baseFailure: both.base.details };
          Object.assign(result.tries.at(-1)!, { base: both.base.result, head: both.head.result });
        }
        return both;
      };

      // Only a test that looks like proof is reviewed. Any other verdict stands without a review.
      const review = async (verdict: Verdict): Promise<Verdict> => {
        if (!reviewer || !lastRun || verdict.result !== "proven") return verdict;
        const limit = costLimitProblem(result.calls, options.maxCost);
        // Without the review that was asked for, the test must not count as proof.
        if (limit) return couldNotTest(`The test fails on base and passes on head, but it was not reviewed. ${limit}`);
        console.log();
        console.log(`Asking ${reviewer.model} to review the test...`);
        result.verdictBeforeReview = verdict;
        const prompt = buildReviewPrompt(claim, context, lastRun.test, lastRun.baseFailure, checkoutDirs);
        try {
          const answer = await recordCall(result.calls, "reviewer", reviewer.model, reviewTest(reviewer, prompt));
          result.review = answer.value;
          console.log();
          console.log(formatReview(answer));
          return applyReview(verdict, answer.value.provesClaim ? "approved" : "rejected");
        } catch (error) {
          console.log();
          console.log(`Review failed: ${(error as Error).message}`);
          return applyReview(verdict, "failed");
        }
      };

      // Only after a proven claim. A change that does not do what it claims must be looked at again anyway.
      const lookForSideEffects = async (verdict: Verdict): Promise<void> => {
        if (!options.sideEffects && !sideEffectsFromFiles) return;
        const search = (result.sideEffects = { tries: [] as SideEffectTry[] } as NonNullable<CheckResult["sideEffects"]>);
        if (verdict.result !== "proven") {
          search.problem = "That only happens when the claim is proven.";
          return;
        }

        // The verdict about the claim stands, whatever goes wrong here.
        try {
          let tests: (NewTest & { behaviour?: string })[];
          if (sideEffectsFromFiles) {
            tests = sideEffectsFromFiles;
          } else {
            const { model, provider } = writer!;
            search.problem = costLimitProblem(result.calls, options.maxCost);
            if (search.problem) return;
            console.log();
            console.log(`Asking ${model} to look for side effects...`);
            const answer = await recordCall(result.calls, "side effects", model, findSideEffects(provider!, buildSideEffectPrompt(claim, context), context));
            ({ tests } = answer.value);
            search.explanation = answer.value.explanation;
            console.log();
            console.log(`${tests.length === 0 ? "No tests written" : `Tests written: ${tests.length}`}. ${search.explanation}`);
            console.log(`\n${formatUsage(answer)}`);
          }

          for (const [i, { behaviour, ...test }] of tests.entries()) {
            console.log();
            console.log(`Possible side effect ${i + 1} of ${tests.length}: ${behaviour ?? options.sideEffectFile![i]}`);
            if (behaviour) console.log(`\n${test.code.trimEnd()}`);
            const unusable = testProblem(test);
            if (unusable) {
              search.tries.push({ behaviour, test, outcome: "no answer", reason: unusable });
              continue;
            }
            const name = `side-effect-${i + 1}`;
            const both = await runOnBoth(test, name, 1);
            const item: SideEffectTry = { behaviour, test, base: both.base.result, head: both.head.result, ...judgeSideEffect(both.base, both.head) };
            if (item.outcome === "found" && !(await staysTheSame(both, (runNumber) => runOnBoth(test, name, runNumber)))) {
              Object.assign(item, { outcome: "no answer", reason: NOT_THE_SAME });
            }
            search.tries.push(item);
            if (item.outcome === "found" && reviewer) await reviewFound(item, both.head.details);
          }
        } catch (error) {
          search.problem = (error as Error).message;
        }
      };

      // Without a review the side effect stays in the list, because hiding it would be the bigger mistake.
      const reviewFound = async (item: SideEffectTry, headFailure: string): Promise<void> => {
        const limit = costLimitProblem(result.calls, options.maxCost);
        if (limit) {
          item.reason += ` It was not reviewed. ${limit}`;
          return;
        }
        console.log();
        console.log(`Asking ${reviewer!.model} to review the side effect...`);
        const prompt = buildSideEffectReviewPrompt(claim, context, item.test, headFailure, checkoutDirs);
        try {
          const answer = await recordCall(result.calls, "side effect reviewer", reviewer!.model, reviewSideEffect(reviewer!, prompt));
          console.log();
          console.log(formatSideEffectReview(answer));
          if (answer.value.isSideEffect) item.reason += " The reviewer agrees that it is a side effect.";
          else Object.assign(item, { outcome: "rejected", reason: answer.value.reason });
        } catch (error) {
          console.log();
          console.log(`Review failed: ${(error as Error).message}`);
          item.reason += " Its review failed.";
        }
      };

      const finish = async (verdict: Verdict): Promise<Verdict> => {
        const final = await review(verdict);
        await lookForSideEffects(final);
        return final;
      };

      const firstPrompt = buildPrompt(claim, context);
      if (testsFromFiles) {
        const toAI = [reviewer && "the review", options.sideEffects && "the search for side effects"].filter((part) => part);
        console.log(`Using --test-file. ${toAI.length > 0 ? `Only ${toAI.join(" and ")} ${toAI.length > 1 ? "are" : "is"} sent to the AI.` : "Nothing is sent to the AI."}`);
      } else if (!writer!.provider) {
        const { name, model } = writer!;
        const { instructions, input } = firstPrompt;
        console.log(`Dry run: nothing was sent. This would go to ${name}, model ${model}:`);
        console.log(`\n${instructions}\n\n${input}`);
        if (options.sideEffects) {
          const search = buildSideEffectPrompt(claim, context);
          console.log();
          console.log("After a proven claim, these instructions would go to the same model, with the same input:");
          console.log(`\n${search.instructions}`);
        }
        if (options.reviewer) {
          console.log();
          console.log("The review is not shown, because it needs a finished test.");
        }
        return undefined;
      }

      const steps: TrySteps = testsFromFiles
        ? {
            run,
            write: async (tryNumber, failed) => {
              if (failed) {
                console.log();
                console.log(`${failed.problem} The AI would get this feedback:`);
                console.log(`\n${formatFeedback(failed, checkoutDirs)}`);
              }
              console.log();
              console.log(`Try ${tryNumber} of ${maxTries}: ${options.testFile![tryNumber - 1]}`);
              const test = testsFromFiles[tryNumber - 1];
              result.tries.push({ test });
              return test;
            },
          }
        : {
            run,
            whyStop: () => costLimitProblem(result.calls, options.maxCost),
            write: async (tryNumber, failed) => {
              const { model, provider } = writer!;
              console.log();
              if (failed) console.log(failed.problem);
              console.log(`Try ${tryNumber} of ${maxTries}: asking ${model} to write a test...`);
              const prompt = failed ? buildRetryPrompt(firstPrompt, failed, checkoutDirs) : firstPrompt;
              const answer = await recordCall(result.calls, "writer", model, writeTest(provider!, prompt));
              result.tries.push(answer.value);
              console.log();
              console.log(formatProposal(answer));
              return answer.value.test;
            },
          };

      try {
        return await finish(await testClaim(maxTries, steps));
      } finally {
        // Also shown when a later call fails, because the earlier ones were still paid for.
        if (result.calls.length > 1) {
          console.log();
          console.log(`Total for ${result.calls.length} AI calls: ${formatCost(totalCost(result.calls))}`);
        }
      }
    };

    const checkVersions = (repo: string, refs: { base: string; head: string }) => withWorktrees(repo, refs, { links: !sandboxed }, async (base, head) => {
      await describe(base);
      await describe(head);

      // Reads the files of both checkouts. None of their code has run yet.
      const python = await collectPythonContext(repo, base, head, options.testProject);
      const typescript = python ? undefined : await collectTypeScriptContext(repo, base, head, options.testProject);
      const language: Language = python ? "Python" : typescript ? "TypeScript" : "C#";
      for (const [option, files] of [["--test-file", options.testFile], ["--side-effect-file", options.sideEffectFile]] as const) {
        if (files?.some((file) => languageOfFile(file) !== language)) {
          throw new Error(`The change is checked as ${language}, so ${option} must be a ${{ Python: ".py", TypeScript: ".ts", "C#": ".cs" }[language]} file.`);
        }
      }
      result.language = language;
      if (python && "reason" in python) return couldNotTest(`No test was written: ${python.reason}`);
      if (typescript && "reason" in typescript) return couldNotTest(`No test was written: ${typescript.reason}`);
      const csharp = python || typescript ? undefined : await collectContext(repo, base, head, options.testProject);
      // Known before the build, so there is no need to wait for it.
      if (csharp && "reason" in csharp) return couldNotTest(`No test was written: ${csharp.reason}`);

      const check = (baseSpace: Workspace, headSpace: Workspace) =>
        checkClaim(baseSpace, headSpace, () =>
          python
            ? preparePythonCheck(claim, baseSpace, headSpace, python, options.timeout)
            : typescript
            ? prepareTypeScriptCheck(claim, baseSpace, headSpace, typescript, options.timeout)
            : prepareCSharpCheck(claim, baseSpace, headSpace, csharp!, options.timeout),
        );
      return sandboxed ? withSandboxes(repo, base, head, { language, folder: python?.setup.folder ?? "." }, check) : check(localWorkspace(base), localWorkspace(head));
    });

    let verdict: Verdict | undefined;
    let uncommitted = 0;
    try {
      if (pullRequest) {
        console.log(`PR:    ${pullRequest.repository}#${pullRequest.number} by ${pullRequest.author}`);
        console.log(`Claim: ${claim}${options.claim === undefined ? " (the title of the pull request)" : ""}`);
        console.log(sandboxed ? "This runs the PR's code in a Docker sandbox." : "This runs the PR's code directly on your computer. Only check PRs you trust.");
        console.log("Downloading the pull request...");
        verdict = await withPullRequest(pullRequest, checkVersions);
      } else {
        const repo = await findRepoRoot(options.repo!);
        console.log(`Repo:  ${repo}`);
        uncommitted = await countUncommitted(repo, options.head);
        if (uncommitted > 0) console.log(uncommittedWarning(uncommitted));
        const start = await findStart(repo, { base: options.base!, head: options.head });
        if (start.baseMovedOn) console.log(`Note:  "${options.base}" has newer commits. The change is compared with the point where it branched off.`);
        if (!sandboxed) console.log("This runs the code directly on your computer, where it can read your files and API keys. For code you do not trust, add --sandbox.");
        verdict = await checkVersions(repo, { base: start.sha, head: options.head });
      }
      result.verdict = verdict;
    } catch (error) {
      result.error = (error as Error).message;
      throw error;
    } finally {
      if (options.json) await saveCheckResult(options.json, result);
    }

    console.log();
    console.log("Temporary folders removed.");
    if (verdict) {
      console.log();
      console.log(formatVerdict(verdict));
      if (result.sideEffects) console.log(formatSideEffects(result.sideEffects));
      if (uncommitted > 0) console.log(uncommittedWarning(uncommitted));
      process.exitCode = EXIT_CODES[verdict.result];
    }
  });

// The provider and model have no default, because the code is sent to that company.
// A dry run gets no provider, because it sends nothing.
async function chooseWriter({ provider: name, model, maxCost, dryRun, sideEffects }: CheckOptions): Promise<{ name: ProviderName; model: string; provider?: AIProvider }> {
  if (!name) {
    throw new Error(`Missing --provider. Choose who writes the test: ${Object.keys(PROVIDERS).join(", ")}. ${sideEffects ? "It is also needed for --side-effects." : "Or use your own test with --test-file."}`);
  }
  if (!model) throw missingModel("--model", name);
  if (maxCost !== undefined) requireKnownPrice(name, model);
  if (dryRun) return { name, model };
  const { apiKeyName, create } = PROVIDERS[name];
  const apiKey = process.env[apiKeyName];
  if (!apiKey) {
    throw new Error(`${apiKeyName} is not set. Set it, or use --dry-run or --test-file to run without the AI.`);
  }
  return { name, model, provider: await create(apiKey, model) };
}

async function createReviewer(name: ProviderName, model: string): Promise<AIProvider> {
  const { apiKeyName, create } = PROVIDERS[name];
  const apiKey = process.env[apiKeyName];
  if (!apiKey) throw new Error(`${apiKeyName} is not set. Set it, or leave out --reviewer.`);
  return create(apiKey, model);
}

// Accepts any folder inside a repository and returns the repository's top folder.
async function findRepoRoot(path: string): Promise<string> {
  const folder = resolve(path);
  try {
    return resolve(await git(folder, ["rev-parse", "--show-toplevel"]));
  } catch {
    throw new Error(`${folder} is not a Git repository`);
  }
}

// A check that is ready to run a new test.
interface PreparedCheck {
  testProject: TestProject;
  context: ChangeContext;
}

// Builds both versions and finds the project for the new test, or returns the verdict when that is not possible.
async function prepareCSharpCheck(
  claim: string,
  base: Workspace,
  head: Workspace,
  collected: Exclude<ContextResult, { reason: string }>,
  timeout: number,
): Promise<PreparedCheck | Verdict> {
  const [baseBuild, headBuild] = await onBoth(base, head, (workspace) => {
    console.log(`Building ${workspace.name}...`);
    return buildCode(workspace, timeout);
  });

  // Printed before the AI call, so a failed call does not lose it.
  console.log();
  console.log(formatReport(claim, baseBuild, headBuild, "C#"));
  console.log();

  // A new test needs both versions to build, so an AI call would be wasted money.
  if (!baseBuild.built || !headBuild.built) {
    const missingSdks = [...new Set([baseBuild.missingSdk, headBuild.missingSdk].filter((sdk) => sdk !== undefined))];
    if (missingSdks.length > 0) {
      return couldNotTest(`Install .NET SDK ${missingSdks.join(" and ")} first: https://dotnet.microsoft.com/download/dotnet`);
    }
    const hint = base.goOffline ? " The sandbox runs Linux and has no logins, so projects for Windows only or with private packages do not build there." : "";
    return couldNotTest(`Base and head must both build first.${hint}`);
  }

  let testProject: TestProject;
  let context: ChangeContext;
  if ("existing" in collected.testProject) {
    const file = collected.testProject.existing;
    testProject = csharpProject(file, () => ({ path: file.path }));
    context = { ...collected.context, testProject: file };
    // The build above leaves this project out when the solution does.
    if (base.goOffline) await onBoth(base, head, (workspace) => restoreProject(workspace, file.path, timeout));
  } else {
    // Built before the AI call too, so a project that cannot work costs nothing.
    console.log("No xUnit project covers the changed code. Adding MergeTrust's own to both temporary copies...");
    const { own } = collected.testProject;
    const added = await addOwnProject(base, head, own, timeout);
    if ("reason" in added) {
      if (added.output) console.log(`\nLast lines of the build output:\n${added.output}`);
      return couldNotTest(`No test was written: ${added.reason}`);
    }
    const { helperProjects } = added;
    if (helperProjects.length < own.helperProjects.length) {
      console.log(`It cannot use the helpers of ${own.helperProjects.join(", ")}, because it does not build with them.`);
    } else if (helperProjects.length > 0) {
      console.log(`It can use the helpers of ${helperProjects.join(", ")}.`);
    }
    testProject = added.project;
    context = { ...collected.context, testProject: testProject.file, ownProject: { helperProjects } };
  }
  // The new test does not need the internet. Without it, a test cannot send anything out.
  await onBoth(base, head, async (workspace) => workspace.goOffline?.());
  return { testProject, context };
}

// Installs the packages of both versions and tries the test framework, or returns the verdict when that does not work.
async function prepareTypeScriptCheck(
  claim: string,
  base: Workspace,
  head: Workspace,
  { context, setup }: Exclude<TypeScriptContext, { reason: string }>,
  timeout: number,
): Promise<PreparedCheck | Verdict> {
  const [baseInstall, headInstall] = await onBoth(base, head, (workspace) => {
    console.log(`Installing the packages of ${workspace.name}...`);
    return installPackages(workspace, setup.packageFile.path, timeout);
  });

  // Printed before the AI call, so a failed call does not lose it.
  console.log();
  console.log(formatReport(claim, baseInstall, headInstall, "TypeScript"));
  console.log();
  if (!baseInstall.built || !headInstall.built) return couldNotTest("The packages of base and head must both install first.");
  await onBoth(base, head, async (workspace) => workspace.goOffline?.()); // only the installation needs the internet

  console.log(`Trying ${FRAMEWORK_NAMES[setup.framework]} on both versions...`);
  const prepared = await prepareTypeScript(base, head, setup, timeout);
  if ("reason" in prepared) {
    if (prepared.output) console.log(`\nOutput:\n${prepared.output}`);
    return couldNotTest(`No test was written: ${prepared.reason}`);
  }
  return { testProject: prepared.project, context: { ...context, testProject: prepared.project.file, typescript: prepared.details } };
}

// Installs both versions and tries pytest, or returns the verdict when that does not work.
async function preparePythonCheck(
  claim: string,
  base: Workspace,
  head: Workspace,
  { context, setup }: Exclude<PythonContext, { reason: string }>,
  timeout: number,
): Promise<PreparedCheck | Verdict> {
  // Always at the same time, because each version has its own environment.
  console.log("Installing base and head with their packages...");
  const [baseInstall, headInstall] = await Promise.all([base, head].map((workspace) => installPython(workspace, setup, timeout)));

  // Printed before the AI call, so a failed call does not lose it.
  console.log();
  console.log(formatReport(claim, baseInstall, headInstall, "Python"));
  console.log();
  if (!baseInstall.built || !headInstall.built) return couldNotTest("Base and head must both install first.");
  await onBoth(base, head, async (workspace) => workspace.goOffline?.()); // only the installation needs the internet

  console.log("Trying pytest on both versions...");
  const prepared = await preparePython(base, head, setup, timeout);
  if ("reason" in prepared) {
    if (prepared.output) console.log(`\nOutput:\n${prepared.output}`);
    return couldNotTest(`No test was written: ${prepared.reason}`);
  }
  return { testProject: prepared.project, context: { ...context, testProject: prepared.project.file, python: prepared.details } };
}

// Containers can work at the same time. On this computer it is one after the other: there, two builds at once
// could get in each other's way.
async function onBoth<T>(base: Workspace, head: Workspace, work: (workspace: Workspace) => Promise<T>): Promise<[T, T]> {
  if (base.goOffline) return Promise.all([work(base), work(head)]);
  return [await work(base), await work(head)];
}

// Shown at the start, and again next to the verdict, where it is not missed.
function uncommittedWarning(files: number): string {
  return `Warning: ${files} ${files === 1 ? "file has" : "files have"} changes that are not committed. MergeTrust only checks commits, so those changes are not part of this check.`;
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
