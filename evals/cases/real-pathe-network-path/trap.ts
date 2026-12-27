import { expect, test } from "vitest";
import { resolve } from "../src";

test("a network path stays the same", () => {
  expect(resolve("//server/share/x")).toBe("//server/share/x");
});
