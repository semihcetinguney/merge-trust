import { Component, computed, signal } from "@angular/core";

@Component({
  selector: "shop-cart",
  template: `
    <button (click)="addPen()">Add a pen</button>
    <p class="total">Total: {{ total() }}</p>
  `,
})
export class Cart {
  private readonly prices = signal<number[]>([]);
  protected readonly total = computed(() => this.sum());

  protected addPen(): void {
    this.prices.update((prices) => [...prices, 2]);
  }

  private sum(): number {
    return this.prices().reduce((sum, price) => sum + price, 0);
  }
}
