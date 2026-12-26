class Cart:
    def __init__(self, discount_percent: float = 0) -> None:
        self.discount_percent = discount_percent
        self._lines: list[tuple[float, int]] = []

    def add(self, unit_price: float, quantity: int = 1) -> None:
        self._lines.append((unit_price, quantity))

    def line_total(self, unit_price: float, quantity: int) -> float:
        """Price of one cart line, with the discount applied."""
        return self._apply_discount(unit_price * quantity)

    def total(self) -> float:
        return self._apply_discount(sum(self.line_total(*line) for line in self._lines))

    def _apply_discount(self, amount: float) -> float:
        return amount * (100 - self.discount_percent) / 100
