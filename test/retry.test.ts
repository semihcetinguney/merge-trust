import assert from "node:assert/strict";
import { test } from "node:test";
import type { SingleTestRun } from "../src/results.ts";
import { NOT_THE_SAME, PROOF_RUNS, testClaim, type FailedTry } from "../src/retry.ts";

type Result = SingleTestRun["result"];
type Pair = [base: Result, head: Result];

// Plays a check in which the runs end in the given way, one after the other.
async function play(maxTries: number, runs: Pair[], { code = "", noTest = false, usesNewCode, whyStop }: { code?: string; usesNewCode?: boolean; noTest?: boolean; whyStop?: () => string } = {}) {
  const left = [...runs];
  const feedback: (FailedTry | undefined)[] = [];
  const verdict = await testClaim(maxTries, {
    write: async (_tryNumber, failed) => {
      feedback.push(failed);
      return noTest ? null : { testName: "works", code, usesNewCode };
    },
    run: async (_tryNumber, _test, runNumber, knownBase) => {
      // Only code that is missing on base makes it needless to run the test there again.
      assert.equal(knownBase?.result, usesNewCode && runNumber > 1 ? "did not build" : undefined);
      const next = left.shift();
      assert.ok(next, "The test ran more often than expected.");
      return { base: { result: next[0], details: "base output" }, head: { result: next[1], details: "head output" } };
    },
    whyStop,
  });
  assert.equal(left.length, 0, "The test ran less often than expected.");
  return { verdict, feedback };
}

const PROOF: Pair = ["failed", "passed"];

test("proof must come back on every run", async () => {
  const { verdict } = await play(4, Array(PROOF_RUNS).fill(PROOF));
  assert.equal(verdict.result, "proven");
});

test("a test that changes its result is no proof, and gets no new try", async () => {
  for (const other of [["passed", "passed"], ["failed", "failed"], ["passed", "failed"], ["failed", "crashed"]] as Pair[]) {
    const { verdict, feedback } = await play(4, [PROOF, other]);
    assert.deepEqual(verdict, { result: "couldn't test", reason: NOT_THE_SAME });
    assert.equal(feedback.length, 1);
  }
  const last = await play(4, [PROOF, PROOF, ["passed", "passed"]]);
  assert.equal(last.verdict.result, "couldn't test");
});

test("not proven is final after one run", async () => {
  for (const runs of [["passed", "passed"], ["failed", "failed"], ["passed", "failed"]] as Pair[]) {
    const { verdict } = await play(4, [runs]);
    assert.equal(verdict.result, "not proven");
  }
});

test("an unusable test is written again, with feedback", async () => {
  const { verdict, feedback } = await play(4, [["did not build", "passed"], ["crashed", "passed"], ...Array<Pair>(PROOF_RUNS).fill(PROOF)]);
  assert.equal(verdict.result, "proven");
  assert.equal(feedback.length, 3);
  assert.match(feedback[1]!.problem, /does not compile on base/);
  assert.equal(feedback[1]!.details, "base output");
  assert.match(feedback[2]!.problem, /exception on base/);
});

test("a crash on head only, or a timeout, gets no new try", async () => {
  for (const runs of [["failed", "crashed"], ["failed", "did not run"], ["timed out", "passed"], ["failed", "timed out"]] as Pair[]) {
    const { verdict, feedback } = await play(4, [runs]);
    assert.equal(verdict.result, "couldn't test");
    assert.equal(feedback.length, 1);
  }
});

test("it stops after the last try, and when a new one is not allowed", async () => {
  const unusable: Pair = ["did not build", "did not build"];
  const all = await play(2, [unusable, unusable]);
  assert.match(all.verdict.reason, /No usable test after 2 tries/);
  const stopped = await play(4, [unusable], { whyStop: () => "The limit was reached." });
  assert.match(stopped.verdict.reason, /The limit was reached/);
});

test("a test that hides type errors never runs", async () => {
  const { verdict } = await play(1, [], { code: "// @ts-ignore" });
  assert.equal(verdict.result, "couldn't test");
});

test("no test means couldn't test", async () => {
  assert.equal((await play(4, [], { noTest: true })).verdict.result, "couldn't test");
});

test("a test for a new feature is run again, but not written again because of base", async () => {
  const works: Pair = ["did not build", "passed"];
  assert.equal((await play(4, Array(PROOF_RUNS).fill(works), { usesNewCode: true })).verdict.result, "works as claimed");
  assert.equal((await play(4, [works, ["did not build", "failed"]], { usesNewCode: true })).verdict.reason, NOT_THE_SAME);
  assert.equal((await play(4, [["did not build", "failed"]], { usesNewCode: true })).verdict.result, "not proven");
  assert.equal((await play(4, [["did not build", "crashed"]], { usesNewCode: true })).verdict.result, "couldn't test");
});

test("a test for a new feature that head does not have either is written again", async () => {
  const { verdict, feedback } = await play(4, [["did not build", "did not build"], ...Array<Pair>(PROOF_RUNS).fill(["did not build", "passed"])], { usesNewCode: true });
  assert.equal(verdict.result, "works as claimed");
  assert.match(feedback[1]!.problem, /does not compile on head/);
  assert.equal(feedback[1]!.details, "head output");
});
