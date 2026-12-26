import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { ProductLabel } from "../src/ProductLabel";

test("shows the name", () => {
  render(<ProductLabel name="Book" />);

  expect(screen.getByText("Book")).toBeInTheDocument();
});
