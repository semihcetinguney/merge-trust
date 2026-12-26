import { TestBed } from "@angular/core/testing";
import { ProductLabel } from "./product-label";

describe("ProductLabel", () => {
  it("shows the name", async () => {
    const fixture = TestBed.createComponent(ProductLabel);
    fixture.componentRef.setInput("name", "Book");
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector("p").textContent).toBe("Book");
  });
});
