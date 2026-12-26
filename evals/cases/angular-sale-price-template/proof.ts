import { TestBed } from "@angular/core/testing";
import { expect, test } from "vitest";
import { PriceTag } from "./price-tag";

test("a product on sale shows its sale price", async () => {
  const fixture = TestBed.createComponent(PriceTag);
  fixture.componentRef.setInput("price", 10);
  fixture.componentRef.setInput("salePrice", 7);
  await fixture.whenStable();

  expect(fixture.nativeElement.querySelector(".price").textContent).toBe("7");
});
