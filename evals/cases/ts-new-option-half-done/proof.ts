import { expect, test } from "vitest";
import { Cart } from "../src/cart";

test("capitals make no difference for the order", () => {
  const cart = new Cart();
  cart.add("Pen");
  cart.add("book");

  expect(cart.names({ sorted: true })).toEqual(["book", "Pen"]);
});
