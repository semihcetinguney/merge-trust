import { useState } from "react";

export function QuantityPicker({ start = 1 }: { start?: number }) {
  const [quantity, setQuantity] = useState(start);

  return (
    <div>
      <button onClick={() => setQuantity(Math.max(1, quantity - 1))}>-</button>
      <span role="status">{quantity}</span>
      <button onClick={() => setQuantity(quantity + 1)}>+</button>
    </div>
  );
}
