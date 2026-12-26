export class Cart {
  private readonly quantities = new Map<string, number>();

  add(name: string, quantity: number): void {
    this.quantities.set(name, this.quantityOf(name) + quantity);
  }

  changeQuantity(name: string, quantity: number): void {
    this.quantities.set(name, quantity);
  }

  quantityOf(name: string): number {
    return this.quantities.get(name) ?? 0;
  }
}
