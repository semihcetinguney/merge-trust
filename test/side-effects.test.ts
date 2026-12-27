import assert from "node:assert/strict";
import { test } from "node:test";
import type { SingleTestRun } from "../src/results.ts";
import { formatSideEffects, judgeSideEffect } from "../src/side-effects.ts";

const run = (result: SingleTestRun["result"]): SingleTestRun => ({ result, details: "" });

test("a side effect passes on base and fails or crashes on head", () => {
  const outcome = (base: SingleTestRun["result"], head: SingleTestRun["result"]) => judgeSideEffect(run(base), run(head)).outcome;
  assert.equal(outcome("passed", "failed"), "found");
  assert.equal(outcome("passed", "crashed"), "found");
  assert.equal(outcome("passed", "passed"), "not found");
  assert.equal(outcome("failed", "passed"), "no answer");
  assert.equal(outcome("crashed", "failed"), "no answer");
  assert.equal(outcome("passed", "timed out"), "no answer");
});

test("the text never says none found when the search failed", () => {
  assert.match(formatSideEffects({ tries: [] }), /none found/);
  assert.match(formatSideEffects({ tries: [], problem: "No answer." }), /not checked\. No answer\./);
});
