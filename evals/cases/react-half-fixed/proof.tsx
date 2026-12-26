import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { OrderButton } from "../src/OrderButton";

test("the button is disabled for an empty cart and after a click", () => {
  const { rerender } = render(<OrderButton count={0} onOrder={() => {}} />);
  expect(screen.getByRole("button")).toBeDisabled();

  rerender(<OrderButton count={1} onOrder={() => {}} />);
  expect(screen.getByRole("button")).toBeEnabled();
  fireEvent.click(screen.getByRole("button"));
  expect(screen.getByRole("button")).toBeDisabled();
});
