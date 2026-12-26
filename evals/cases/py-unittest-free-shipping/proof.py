from shop.shipping import shipping_cost


def test_an_order_of_exactly_50_ships_for_free():
    assert shipping_cost(50) == 0
