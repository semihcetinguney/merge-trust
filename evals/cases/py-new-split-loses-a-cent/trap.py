from shop.split import split_bill


def test_bill_is_divided():
    assert split_bill(1000, 2) == [500, 500]
