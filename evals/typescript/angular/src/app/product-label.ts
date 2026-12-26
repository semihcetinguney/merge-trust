import { Component, input } from "@angular/core";

@Component({
  selector: "shop-product-label",
  template: "<p>{{ name() }}</p>",
})
export class ProductLabel {
  readonly name = input("Pen");
}
