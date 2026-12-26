import { testProblem, type NewTest } from "./new-test.js";
import type { SingleTestRun } from "./results.js";
import { couldNotTest, judge, type Verdict } from "./verdict.js";

// A test that gave no real answer, and what the next test must do better.
export interface FailedTry {
  test: NewTest;
  problem: string;
  details: string; // the compiler errors or the exception; can be empty
}

// The two steps of one try. They are passed in, so this file does not depend on
// where a test comes from: any AI provider, or a file.
export interface TrySteps {
  // `failed` is the previous try, or undefined for the first one. Returns null when no test is possible.
  write(tryNumber: number, failed: FailedTry | undefined): Promise<NewTest | null>;
  run(tryNumber: number, test: NewTest): Promise<{ base: SingleTestRun; head: SingleTestRun }>;
  // Asked before every new try: a reason to stop, such as a cost limit, or undefined to go on.
  whyStop?(): string | undefined;
}

// Gets a test and runs it, again and again until it gives a real answer or `maxTries` is reached.
// A real answer is final, also when it is "not proven". Asking for another test then
// would mean trying until something looks like proof.
export async function testClaim(maxTries: number, steps: TrySteps): Promise<Verdict> {
  let failed: FailedTry | undefined;
  for (let tryNumber = 1; ; tryNumber++) {
    const test = await steps.write(tryNumber, failed);
    if (!test) return couldNotTest("The AI wrote no test.");

    let verdict: Verdict;
    const problem = testProblem(test);
    if (problem) {
      verdict = couldNotTest(problem);
      failed = { test, problem, details: "" };
    } else {
      const { base, head } = await steps.run(tryNumber, test);
      verdict = judge(base, head);
      failed = whatToFix(test, base, head);
    }

    if (!failed) return verdict;
    if (tryNumber >= maxTries) {
      return tryNumber === 1 ? verdict : { ...verdict, reason: `${verdict.reason} No usable test after ${tryNumber} tries.` };
    }
    const stop = steps.whyStop?.();
    if (stop) return { ...verdict, reason: `${verdict.reason} ${stop}` };
  }
}

// Returns undefined when a new test must not be asked for.
function whatToFix(test: NewTest, base: SingleTestRun, head: SingleTestRun): FailedTry | undefined {
  // Another try could take the full time limit again, and the code itself may be what hangs.
  if (base.result === "timed out" || head.result === "timed out") return undefined;

  const baseProblem = describeProblem(test, base, "base");
  if (baseProblem) return { test, problem: baseProblem, details: base.details };

  // The test worked on base. If it then crashes on head, or takes the whole test process down
  // ("did not run"), the new code may be broken. A new test could hide that.
  if (head.result === "did not build") {
    return { test, problem: describeProblem(test, head, "head")!, details: head.details };
  }
  return undefined;
}

function describeProblem(test: NewTest, run: SingleTestRun, name: string): string | undefined {
  switch (run.result) {
    case "did not build":
      return `The test does not compile on ${name}.`;
    case "did not run":
      return `The test did not run on ${name}. It must not be skipped, and ${test.className === undefined ? "its imports must work" : "className and testName must match the code"}.`;
    case "crashed":
      return `The test ended with an exception on ${name} instead of failing at an assertion.`;
    default:
      return undefined;
  }
}
