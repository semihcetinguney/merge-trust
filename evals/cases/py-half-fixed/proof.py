import pytest

from shop.cart import Cart


def test_quantities_below_1_are_rejected():
    cart = Cart()
    cart.add("Pen", 2)

    with pytest.raises(ValueError):
        cart.add("Pen", 0)
    with pytest.raises(ValueError):
        cart.change_quantity("Pen", 0)
