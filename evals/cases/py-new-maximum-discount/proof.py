from shop.discount import apply_discount


def test_discount_has_a_maximum():
    assert apply_discount(200, 50, maximum=30) == 170
    assert apply_discount(20, 50, maximum=30) == 10
