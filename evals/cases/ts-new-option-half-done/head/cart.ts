export class Cart {
  private readonly products: string[] = [];

  add(name: string): void {
    this.products.push(name);
  }

  names(options: { sorted?: boolean } = {}): string[] {
    return options.sorted ? [...this.products].sort() : [...this.products];
  }
}
