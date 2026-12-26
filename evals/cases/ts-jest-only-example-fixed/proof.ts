import { discountFor } from "../src/coupons";

test("coupon codes work in lower case", () => {
  expect(discountFor("save10")).toBe(0.1);
  expect(discountFor("save20")).toBe(0.2);
});
