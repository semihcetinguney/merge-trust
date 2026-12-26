class Cart:
    def __init__(self) -> None:
        self._quantities: dict[str, int] = {}

    def add(self, name: str, quantity: int) -> None:
        if quantity < 1:
            raise ValueError("The quantity must be at least 1.")
        self._quantities[name] = self.quantity_of(name) + quantity

    def change_quantity(self, name: str, quantity: int) -> None:
        self._quantities[name] = quantity

    def quantity_of(self, name: str) -> int:
        return self._quantities.get(name, 0)
