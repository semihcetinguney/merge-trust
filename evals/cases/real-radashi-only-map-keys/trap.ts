import { expect, test } from "vitest";
import * as _ from "radashi";

test("mapKeys handles symbol keys", () => {
  const key = Symbol("key");

  expect(Object.getOwnPropertySymbols(_.mapKeys({ [key]: 1 }, (name) => name))).toEqual([key]);
});
