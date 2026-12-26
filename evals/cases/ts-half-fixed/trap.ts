import { expect, test } from "vitest";
import { Cart } from "../src/cart";

test("adding a quantity below 1 is rejected", () => {
  expect(() => new Cart().add("Pen", 0)).toThrow(RangeError);
});
