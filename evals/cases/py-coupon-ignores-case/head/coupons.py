COUPONS = {"SAVE10": 10, "SAVE20": 20}


def price_to_pay(price: float, coupon: str | None = None) -> float:
    """The price after the coupon. An unknown coupon gives no discount."""
    discount = COUPONS.get(coupon.upper(), 0)
    return price * (100 - discount) / 100
