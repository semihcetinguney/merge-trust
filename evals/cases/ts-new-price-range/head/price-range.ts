export function formatPriceRange(lowest: number, highest: number): string {
  return lowest === highest ? lowest.toFixed(2) : `${lowest.toFixed(2)} - ${highest.toFixed(2)}`;
}
