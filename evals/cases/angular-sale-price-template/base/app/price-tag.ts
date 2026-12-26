import { Component, input } from "@angular/core";

@Component({
  selector: "shop-price-tag",
  templateUrl: "./price-tag.html",
})
export class PriceTag {
  readonly price = input.required<number>();
  readonly salePrice = input<number>();
}
