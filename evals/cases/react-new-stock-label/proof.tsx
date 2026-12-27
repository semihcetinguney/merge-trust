import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import { StockLabel } from "../src/StockLabel";

test("the label shows how much is left", () => {
  const { container, rerender } = render(<StockLabel stock={0} />);
  expect(container.textContent).toBe("Sold out");

  rerender(<StockLabel stock={2} />);
  expect(container.textContent).toBe("Only 2 left");
});
