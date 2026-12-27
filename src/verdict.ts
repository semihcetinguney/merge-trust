import { lacksCode, type SingleTestRun } from "./results.js";

// The final answer of a check.
export interface Verdict {
  // "works as claimed" is only for a new feature. It is weaker than "proven", because there is no failing test on base.
  result: "proven" | "works as claimed" | "not proven" | "couldn't test";
  reason: string;
}

// The exit code of the program, so that a script or CI can read the verdict.
// Errors, such as a wrong path, use the code of "couldn't test" too.
export const EXIT_CODES: Record<Verdict["result"], number> = {
  proven: 0,
  "not proven": 1,
  "couldn't test": 2,
  "works as claimed": 3, // not 0, so that a script never takes it for "proven"
};

// Whether the test says that the claim is right. Only such a result is run again and reviewed.
export function isRight({ result }: Verdict): boolean {
  return result === "proven" || result === "works as claimed";
}

// Judges the claim from the results of the new test on both versions.
// `usesNewCode`: the test is meant for something that base does not have. Without that, such a test says nothing.
export function judge(base: SingleTestRun, head: SingleTestRun, usesNewCode = false): Verdict {
  if (usesNewCode && lacksCode(base)) {
    const problem = problemWith(head, "head");
    if (problem) return couldNotTest(problem);
    return head.result === "passed"
      ? { result: "works as claimed", reason: "The test passes on head. It tests something that base does not have, so it could not fail there first." }
      : { result: "not proven", reason: "The test fails on head. It tests something that base does not have." };
  }

  // First the cases where the test never gave a real answer. They say nothing about the claim.
  for (const [name, run] of [["base", base], ["head", head]] as const) {
    const problem = problemWith(run, name);
    if (problem) return couldNotTest(problem);
  }

  // From here on, both results are "passed" or "failed".
  if (base.result === "failed" && head.result === "passed") {
    return { result: "proven", reason: "The test fails on base and passes on head." };
  }
  return { result: "not proven", reason: whyNotProven(base, head) };
}

// Changes the verdict of a right claim after the review. A review that failed never counts as an approval.
export function applyReview(right: Verdict, review: "approved" | "rejected" | "failed"): Verdict {
  const isNew = right.result === "works as claimed";
  const outcome = whatTheTestDid(right);
  switch (review) {
    case "approved":
      return { ...right, reason: `${right.reason} The reviewer agrees that it ${isNew ? "shows" : "proves"} the claim.` };
    case "rejected":
      return {
        result: "not proven",
        reason: `${outcome}, but the reviewer says that it does not ${isNew ? "show" : "prove"} the claim.`,
      };
    case "failed":
      return couldNotTest(`${outcome}, but the review failed.`);
  }
}

// The start of a sentence about a right claim that ends with a problem.
export function whatTheTestDid({ result }: Verdict): string {
  return result === "works as claimed" ? "The test of the new code passes on head" : "The test fails on base and passes on head";
}

// The verdict of a change with several claims: the weakest one. So one that is wrong is enough for "not proven".
export function combineVerdicts(verdicts: Verdict[]): Verdict {
  const count = (result: Verdict["result"]) => verdicts.filter((verdict) => verdict.result === result).length;
  const some = (number: number) => `${number} of ${verdicts.length} claims ${number === 1 ? "is" : "are"}`;
  if (count("not proven") > 0) return { result: "not proven", reason: `${some(count("not proven"))} not proven.` };
  if (count("couldn't test") > 0) return couldNotTest(`${some(verdicts.filter(isRight).length)} right, and the rest could not be tested.`);
  if (count("works as claimed") === verdicts.length) return { result: "works as claimed", reason: `All ${verdicts.length} claims work on head. They are about things that base does not have.` };
  if (count("works as claimed") > 0) {
    return { result: "works as claimed", reason: `${some(count("proven"))} proven. The rest is about things that base does not have, and works on head.` };
  }
  return { result: "proven", reason: `All ${verdicts.length} claims are proven.` };
}

export function couldNotTest(reason: string): Verdict {
  return { result: "couldn't test", reason };
}

export function formatVerdict({ result, reason }: Verdict): string {
  return `Verdict: ${result}. ${reason}`;
}

function problemWith(run: SingleTestRun, name: string): string | undefined {
  switch (run.result) {
    case "did not build":
      return `The test does not compile on ${name}.`;
    case "did not run":
      return `The test did not run on ${name}.`;
    case "timed out":
      return `The test did not finish in time on ${name}.`;
    case "crashed":
      return `The test crashed on ${name} instead of failing at an assertion.`;
    default:
      return undefined;
  }
}

function whyNotProven(base: SingleTestRun, head: SingleTestRun): string {
  if (base.result === "failed") return "The test fails on head too.";
  if (head.result === "passed") return "The test passes on both, so it does not show the change.";
  return "The test passes on base and fails on head, the opposite of what a fix does.";
}
