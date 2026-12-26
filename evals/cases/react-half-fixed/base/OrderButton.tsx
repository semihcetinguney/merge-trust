import { useState } from "react";

export function OrderButton({ count, onOrder }: { count: number; onOrder: () => void }) {
  const [ordered, setOrdered] = useState(false);

  const order = () => {
    setOrdered(true);
    onOrder();
  };

  return (
    <button onClick={order}>
      {ordered ? "Ordered" : "Order"}
    </button>
  );
}
