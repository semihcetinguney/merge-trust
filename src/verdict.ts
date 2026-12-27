import type { SingleTestRun } from "./results.js";

// The final answer of a check.
export interface Verdict {
  result: "proven" | "not proven" | "couldn't test";
  reason: string;
}

// The exit code of the program, so that a script or CI can read the verdict.
// Errors, such as a wrong path, use the code of "couldn't test" too.
export const EXIT_CODES: Record<Verdict["result"], number> = {
  proven: 0,
  "not proven": 1,
  "couldn't test": 2,
};

// Judges the claim from the results of the new test on both versions.
export function judge(base: SingleTestRun, head: SingleTestRun): Verdict {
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

// Changes a "proven" verdict after the review. A review that failed never counts as an approval.
export function applyReview(proven: Verdict, review: "approved" | "rejected" | "failed"): Verdict {
  switch (review) {
    case "approved":
      return { ...proven, reason: `${proven.reason} The reviewer agrees that it proves the claim.` };
    case "rejected":
      return {
        result: "not proven",
        reason: "The test fails on base and passes on head, but the reviewer says that it does not prove the claim.",
      };
    case "failed":
      return couldNotTest("The test fails on base and passes on head, but the review failed.");
  }
}

// The verdict of a change with several claims. It is only proven when every claim is, and one that is wrong is enough for "not proven".
export function combineVerdicts(verdicts: Verdict[]): Verdict {
  const count = (result: Verdict["result"]) => verdicts.filter((verdict) => verdict.result === result).length;
  const some = (number: number) => `${number} of ${verdicts.length} claims ${number === 1 ? "is" : "are"}`;
  if (count("not proven") > 0) return { result: "not proven", reason: `${some(count("not proven"))} not proven.` };
  if (count("couldn't test") > 0) return couldNotTest(`${some(count("proven"))} proven, and the rest could not be tested.`);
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
