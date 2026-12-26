def shipping_cost(total: float) -> float:
    """Orders from 50 ship for free."""
    return 0 if total >= 50 else 4.95
