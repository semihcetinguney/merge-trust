import { TestBed } from "@angular/core/testing";
import { expect, test } from "vitest";
import { Cart } from "./cart";

test("adding a product changes the total", async () => {
  const fixture = TestBed.createComponent(Cart);
  await fixture.whenStable();

  fixture.nativeElement.querySelector("button").click();
  await fixture.whenStable();

  expect(fixture.nativeElement.querySelector(".total").textContent).toBe("Total: 2");
});
