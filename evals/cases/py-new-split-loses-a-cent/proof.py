from shop.split import split_bill


def test_parts_are_the_full_amount():
    assert sum(split_bill(1000, 3)) == 1000
