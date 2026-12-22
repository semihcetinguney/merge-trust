import type { Verdict } from "../verdict.js";

// The right verdict of a case, and the one that MergeTrust gave.
export interface Judged {
  expected: Verdict["result"];
  actual: Verdict["result"];
}

export interface Score {
  fakeFixesProven: number; // the worst mistake: MergeTrust says that a fake fix works
  fakeFixes: number;
  realFixesNotProven: number; // includes "couldn't test"
  realFixes: number;
  rightVerdicts: number;
  cases: number;
}

// Counts only cases that got a verdict, so an error is never a right or a wrong verdict.
export function score(judged: Judged[]): Score {
  const fake = judged.filter((c) => c.expected === "not proven");
  const real = judged.filter((c) => c.expected === "proven");
  return {
    fakeFixesProven: fake.filter((c) => c.actual === "proven").length,
    fakeFixes: fake.length,
    realFixesNotProven: real.filter((c) => c.actual !== "proven").length,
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
    line('Fake fixes called "proven":', (s) => `${s.fakeFixesProven} of ${s.fakeFixes}`),
    line("Real fixes not proven:", (s) => `${s.realFixesNotProven} of ${s.realFixes}`),
    line("Right verdicts:", (s) => `${s.rightVerdicts} of ${s.cases}`),
  ].join("\n");
}
