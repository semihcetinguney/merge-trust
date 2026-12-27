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

test("a test for a new feature is never proof, and must need what base does not have", () => {
  for (const base of RESULTS) {
    for (const head of RESULTS) {
      const { result } = judge(run(base), run(head), true);
      if (base !== "did not build") assert.equal(result, judge(run(base), run(head)).result, `base ${base}, head ${head}`);
      else assert.equal(result, head === "passed" ? "works as claimed" : head === "failed" ? "not proven" : "couldn't test", `head ${head}`);
    }
  }
  // Python has no build that fails.
  const missing = { ...run("crashed"), missing: true };
  assert.equal(judge(missing, run("passed"), true).result, "works as claimed");
  assert.equal(judge(missing, run("passed")).result, "couldn't test");
  assert.equal(judge(run("crashed"), run("passed"), true).result, "couldn't test");
});

test("a new feature needs an approval too", () => {
  const works = judge(run("did not build"), run("passed"), true);
  assert.equal(applyReview(works, "approved").result, "works as claimed");
  assert.equal(applyReview(works, "rejected").result, "not proven");
  assert.equal(applyReview(works, "failed").result, "couldn't test");
});

test("only an approval keeps a claim proven", () => {
  const proven = judge(run("failed"), run("passed"));
  assert.equal(applyReview(proven, "approved").result, "proven");
  assert.equal(applyReview(proven, "rejected").result, "not proven");
  assert.equal(applyReview(proven, "failed").result, "couldn't test");
});

test("each verdict has the exit code that the README promises", () => {
  assert.deepEqual(EXIT_CODES, { proven: 0, "not proven": 1, "couldn't test": 2, "works as claimed": 3 });
});
