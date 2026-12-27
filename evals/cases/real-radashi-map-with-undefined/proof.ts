import { expect, test } from "vitest";
import * as _ from "radashi";

test("a missing key is not the same as undefined", () => {
  expect(_.isMapEqual(new Map([["a", undefined]]), new Map([["b", undefined]]))).toBe(false);
});
