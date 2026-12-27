def apply_discount(price: float, percent: float, maximum: float | None = None) -> float:
    discount = price * percent / 100
    if maximum is not None:
        discount = min(discount, maximum)
    return price - discount
