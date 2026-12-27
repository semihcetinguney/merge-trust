import assert from "node:assert/strict";
import { test } from "node:test";
import { sizeProblem } from "../src/context.ts";

const file = (path: string, size: number) => ({ path, text: "x".repeat(size) });

test("a change up to the limit can be sent", () => {
  assert.equal(sizeProblem("x".repeat(50_000), [file("cart.py", 150_000)]), undefined);
});

test("a change over the limit names its size and the largest files", () => {
  const problem = sizeProblem("x".repeat(1_000), [file("small.py", 10), file("cart.py", 90_000), file("test_cart.py", 120_000)])!;
  assert.match(problem, /211,010 characters/);
  assert.match(problem, /the limit is 200,000/);
  assert.match(problem, /The largest parts are test_cart\.py \(120,000\) and cart\.py \(90,000\)\./);
});
