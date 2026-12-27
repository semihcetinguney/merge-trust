import assert from "node:assert/strict";
import { test } from "node:test";
import type { SingleTestRun } from "../src/results.ts";
import { applyReview, EXIT_CODES, judge } from "../src/verdict.ts";

type Result = SingleTestRun["result"];
const RESULTS: Result[] = ["passed", "failed", "crashed", "timed out", "did not build", "did not run"];
const run = (result: Result): SingleTestRun => ({ result, details: "" });

test("only a test that fails on base and passes on head is proof", () => {
  for (const base of RESULTS) {
    for (const head of RESULTS) {
      const { result } = judge(run(base), run(head));
      const answered = [base, head].every((one) => one === "passed" || one === "failed");
      const expected = !answered ? "couldn't test" : base === "failed" && head === "passed" ? "proven" : "not proven";
      assert.equal(result, expected, `base ${base}, head ${head}`);
    }
  }
});

test("only an approval keeps a claim proven", () => {
  const proven = judge(run("failed"), run("passed"));
  assert.equal(applyReview(proven, "approved").result, "proven");
  assert.equal(applyReview(proven, "rejected").result, "not proven");
  assert.equal(applyReview(proven, "failed").result, "couldn't test");
});

test("each verdict has the exit code that the README promises", () => {
  assert.deepEqual(EXIT_CODES, { proven: 0, "not proven": 1, "couldn't test": 2 });
});
