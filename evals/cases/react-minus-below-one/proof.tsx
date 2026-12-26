import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { QuantityPicker } from "../src/QuantityPicker";

test("the quantity stays at 1", () => {
  render(<QuantityPicker start={2} />);
  const minus = screen.getByRole("button", { name: "-" });

  fireEvent.click(minus);
  fireEvent.click(minus);

  expect(screen.getByRole("status")).toHaveTextContent(/^1$/);
});
