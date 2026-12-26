const FREE_FROM = 50;
const COST = 4.95;

export function shippingCost(orderTotal: number): number {
  return orderTotal >= FREE_FROM ? 0 : COST;
}
