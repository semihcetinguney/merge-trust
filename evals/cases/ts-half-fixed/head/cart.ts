export class Cart {
  private readonly quantities = new Map<string, number>();

  add(name: string, quantity: number): void {
    if (quantity < 1) throw new RangeError("The quantity must be at least 1.");
    this.quantities.set(name, this.quantityOf(name) + quantity);
  }

  changeQuantity(name: string, quantity: number): void {
    this.quantities.set(name, quantity);
  }

  quantityOf(name: string): number {
    return this.quantities.get(name) ?? 0;
  }
}
