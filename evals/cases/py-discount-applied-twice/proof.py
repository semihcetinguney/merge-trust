from shop.cart import Cart


def test_total_applies_the_discount_once():
    cart = Cart(discount_percent=10)
    cart.add(100)

    assert cart.total() == 90
