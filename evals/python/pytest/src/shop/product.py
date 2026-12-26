from dataclasses import dataclass


@dataclass
class Product:
    name: str
    price: float

    @property
    def label(self) -> str:
        return f"{self.name} ({self.price:.2f})"
