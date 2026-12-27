export function StockLabel({ stock }: { stock: number }) {
  if (stock === 0) return <p>Sold out</p>;
  return <p>{stock < 5 ? `Only ${stock} left` : "In stock"}</p>;
}
