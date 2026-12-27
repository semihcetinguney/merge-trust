import assert from "node:assert/strict";
import { test } from "node:test";
import { recordCall, totalCost, type AICall } from "../src/check-result.ts";
import { costLimitProblem, parseDollars, requireKnownPrice } from "../src/cost-limit.ts";
import { UnusableAnswerError } from "../src/provider.ts";

const call = (costUsd: number | undefined): AICall => ({ role: "writer", model: "m", inputTokens: 1, outputTokens: 1, costUsd });

test("the total is unknown when one cost is unknown", () => {
  assert.equal(totalCost([]), 0);
  assert.equal(totalCost([call(0.25), call(0.5)]), 0.75);
  assert.equal(totalCost([call(0.25), call(undefined)]), undefined);
});

test("no new call starts once the limit is reached or a cost is unknown", () => {
  assert.equal(costLimitProblem([call(5)], undefined), undefined);
  assert.equal(costLimitProblem([call(0.49)], 0.5), undefined);
  assert.match(costLimitProblem([call(0.25), call(0.25)], 0.5)!, /was reached/);
  assert.match(costLimitProblem([call(undefined)], 0.5)!, /not known/);
});

test("--max-cost accepts only an amount above 0", () => {
  assert.equal(parseDollars("0.50"), 0.5);
  for (const value of ["0", "-1", "", "one", "Infinity"]) assert.throws(() => parseDollars(value), value);
});

test("a cost limit needs a known price, unless the provider reports the cost", () => {
  assert.throws(() => requireKnownPrice("anthropic", "no-such-model"), /price/);
  assert.doesNotThrow(() => requireKnownPrice("openrouter", "no-such-model"));
});

test("a call that failed is still counted", async () => {
  const calls: AICall[] = [];
  const usage = { model: "m", inputTokens: 10, outputTokens: 5, costUsd: 0.1 };
  await assert.rejects(recordCall(calls, "writer", "m", Promise.reject(new UnusableAnswerError("cut off", usage))));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].costUsd, 0.1);
  assert.match(calls[0].error!, /^cut off/);
});
