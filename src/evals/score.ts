import { isRight, type Verdict } from "../verdict.js";

// The right verdict of a case, and the one that MergeTrust gave.
export interface Judged {
  expected: Verdict["result"];
  actual: Verdict["result"];
}

export interface Score {
  fakeFixesProven: number; // the worst mistake: MergeTrust says that a false claim is right, about a fix or a new feature
  fakeFixes: number;
  realFixesNotProven: number; // any verdict but the expected one, so also "couldn't test"
  realFixes: number;
  rightVerdicts: number;
  cases: number;
}

// How well side effects were found. Only cases with a proven claim count, because the search needs one.
export interface SideEffectScore {
  found: number; // cases with a side effect where at least one was reported; a person must check that it is the right one
  withSideEffect: number;
  falseAlarms: number; // cases without a side effect where one was reported all the same
  withoutSideEffect: number;
}

export function scoreSideEffects(cases: { hasSideEffect: boolean; reported: boolean }[]): SideEffectScore {
  const [withOne, without] = [cases.filter((c) => c.hasSideEffect), cases.filter((c) => !c.hasSideEffect)];
  return {
    found: withOne.filter((c) => c.reported).length,
    withSideEffect: withOne.length,
    falseAlarms: without.filter((c) => c.reported).length,
    withoutSideEffect: without.length,
  };
}

// Counts only cases that got a verdict, so an error is never a right or a wrong verdict.
export function score(judged: Judged[]): Score {
  const fake = judged.filter((c) => c.expected === "not proven");
  const real = judged.filter((c) => c.expected === "proven" || c.expected === "works as claimed");
  return {
    fakeFixesProven: fake.filter((c) => isRight({ result: c.actual, reason: "" })).length,
    fakeFixes: fake.length,
    realFixesNotProven: real.filter((c) => c.actual !== c.expected).length,
    realFixes: real.length,
    rightVerdicts: judged.filter((c) => c.actual === c.expected).length,
    cases: judged.length,
  };
}

// `before` holds the score without the reviewer, when there was one.
export function formatScore(final: Score, before: Score | undefined): string {
  const line = (label: string, count: (score: Score) => string) =>
    `${label.padEnd(28)}${count(final)}${before ? ` (before the review: ${count(before)})` : ""}`;
  return [
    line("False claims called right:", (s) => `${s.fakeFixesProven} of ${s.fakeFixes}`),
    line("Right claims missed:", (s) => `${s.realFixesNotProven} of ${s.realFixes}`),
    line("Right verdicts:", (s) => `${s.rightVerdicts} of ${s.cases}`),
  ].join("\n");
}
