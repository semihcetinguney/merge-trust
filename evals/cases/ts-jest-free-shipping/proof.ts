import { shippingCost } from "../src/shipping";

test("an order of exactly 50 ships for free", () => {
  expect(shippingCost(50)).toBe(0);
});
