import { expect, test } from "vitest";
import * as _ from "radashi";

test("symbol keys are handled by all three", () => {
  const key = Symbol("key");
  const source = { [key]: 1 };

  const results = [
    _.mapKeys(source, (name) => name),
    _.mapValues(source, (value) => value),
    _.mapEntries(source, (name, value) => [name, value]),
  ];

  expect(results.map((result) => Object.getOwnPropertySymbols(result).length)).toEqual([1, 1, 1]);
});
