export class Cart {
  private readonly products: string[] = [];

  add(name: string): void {
    this.products.push(name);
  }

  names(): string[] {
    return [...this.products];
  }
}
