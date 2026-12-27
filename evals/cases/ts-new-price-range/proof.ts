import { expect, test } from "vitest";
import { formatPriceRange } from "../src/price-range";

test("a price range is shown as one or two prices", () => {
  expect(formatPriceRange(5, 9.5)).toBe("5.00 - 9.50");
  expect(formatPriceRange(5, 5)).toBe("5.00");
});
