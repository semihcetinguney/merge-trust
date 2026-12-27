import { expect, test } from "vitest";
import * as _ from "radashi";

test("separators at the start are ignored", () => {
  expect([_.camel("_foo_bar"), _.snake("-foo-bar")]).toEqual(["fooBar", "foo_bar"]);
});
