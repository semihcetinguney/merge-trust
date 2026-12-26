import type { Product } from "./product";

export class Cart {
  private readonly products: Product[] = [];

  constructor(private readonly discount = 0) {}

  add(product: Product): void {
    this.products.push({ ...product, price: this.withDiscount(product.price) });
  }

  total(): number {
    return this.withDiscount(this.products.reduce((sum, product) => sum + product.price, 0));
  }

  private withDiscount(amount: number): number {
    return amount * (1 - this.discount);
  }
}
