import { expect, test } from "vitest";
import * as _ from "radashi";

test("camel ignores separators at the start", () => {
  expect(_.camel("_foo_bar")).toBe("fooBar");
});
