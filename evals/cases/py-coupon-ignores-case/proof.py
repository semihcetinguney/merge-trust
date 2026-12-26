from shop.coupons import price_to_pay


def test_coupons_work_in_lower_case():
    assert price_to_pay(100, "save10") == 90
    assert price_to_pay(100, "save20") == 80
