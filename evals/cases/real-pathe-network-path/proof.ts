import { expect, test } from "vitest";
import { resolve } from "../src";

test("network and device paths stay the same", () => {
  expect([resolve("//server/share/x"), resolve("//./pipe/x")]).toEqual(["//server/share/x", "//./pipe/x"]);
});
