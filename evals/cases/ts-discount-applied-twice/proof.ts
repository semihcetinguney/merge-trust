import { expect, test } from "vitest";
import { Cart } from "../src/cart";

test("the discount is applied once", () => {
  const cart = new Cart(0.1);
  cart.add({ name: "Book", price: 100 });

  expect(cart.total()).toBeCloseTo(90);
});
