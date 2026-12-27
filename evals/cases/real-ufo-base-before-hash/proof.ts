import { expect, test } from "vitest";
import { withoutBase } from "../src";

test("only a whole path part counts as the base", () => {
  const inputs = ["/admin-panel", "/admin/users", "/admin?page=2", "/admin#top"];

  expect(inputs.map((input) => withoutBase(input, "/admin"))).toEqual(["/admin-panel", "/users", "/?page=2", "/#top"]);
});
