import { discountFor } from "../src/coupons";

test("save10 works in lower case", () => {
  expect(discountFor("save10")).toBe(0.1);
});
