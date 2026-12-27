import { expect, test } from "vitest";
import { withoutBase } from "../src";

test("a longer name is not below the base", () => {
  expect(withoutBase("/admin-panel", "/admin")).toBe("/admin-panel");
  expect(withoutBase("/admin/users", "/admin")).toBe("/users");
});
