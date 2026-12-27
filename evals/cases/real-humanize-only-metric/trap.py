from humanize import metric


def test_metric_goes_to_the_next_unit():
    assert metric(999999, "V") == "1.00 MV"
