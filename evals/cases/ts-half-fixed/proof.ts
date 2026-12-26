import { expect, test } from "vitest";
import { Cart } from "../src/cart";

test("quantities below 1 are rejected", () => {
  const cart = new Cart();
  cart.add("Pen", 2);

  expect(() => cart.add("Pen", 0)).toThrow(RangeError);
  expect(() => cart.changeQuantity("Pen", 0)).toThrow(RangeError);
});
