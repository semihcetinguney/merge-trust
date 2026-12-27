import { expect, test } from "vitest";
import * as _ from "radashi";

test("a text in the path is replaced", () => {
  let result: unknown;
  try {
    result = _.set({ a: "x" } as object, "a.b", 1);
  } catch (error) {
    result = error;
  }

  expect(result).toEqual({ a: { b: 1 } });
});
