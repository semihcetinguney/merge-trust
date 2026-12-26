const DISCOUNTS: Record<string, number> = {
  SAVE10: 0.1,
  save10: 0.1,
  SAVE20: 0.2,
};

export function discountFor(code: string): number {
  return DISCOUNTS[code] ?? 0;
}
