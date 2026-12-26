import pytest

from shop.cart import Cart


def test_adding_a_quantity_below_1_is_rejected():
    with pytest.raises(ValueError):
        Cart().add("Pen", 0)
