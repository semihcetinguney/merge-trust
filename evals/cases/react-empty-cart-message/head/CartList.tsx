export function CartList({ products }: { products: string[] }) {
  if (products.length === 0) return <p>Your cart is empty</p>;

  return (
    <ul>
      {products.map((product) => (
        <li key={product}>{product}</li>
      ))}
    </ul>
  );
}
