import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { OrderButton } from "../src/OrderButton";

test("the button is disabled for an empty cart", () => {
  render(<OrderButton count={0} onOrder={() => {}} />);

  expect(screen.getByRole("button")).toBeDisabled();
});
