import { expect, test } from "vitest";
import { Cart } from "../src/cart";

test("names can be sorted", () => {
  const cart = new Cart();
  cart.add("Pen");
  cart.add("Book");

  expect(cart.names({ sorted: true })).toEqual(["Book", "Pen"]);
});
