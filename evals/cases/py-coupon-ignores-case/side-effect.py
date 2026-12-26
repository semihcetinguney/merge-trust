from shop.coupons import price_to_pay


def test_paying_without_a_coupon_costs_the_full_price():
    assert price_to_pay(100) == 100
