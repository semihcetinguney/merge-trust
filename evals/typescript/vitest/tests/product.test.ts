import { expect, test } from "vitest";
import { label } from "../src/product";

test("the label starts with the name", () => {
  expect(label({ name: "Pen", price: 2 })).toMatch(/^Pen/);
});
