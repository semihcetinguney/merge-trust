import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { CartList } from "../src/CartList";

test("an empty cart shows a message", () => {
  render(<CartList products={[]} />);

  expect(screen.queryByText("Your cart is empty")).toBeInTheDocument();
});
