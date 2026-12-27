from humanize import metric, naturalsize


def test_rounding_goes_to_the_next_unit():
    assert (metric(999999, "V"), naturalsize(999999)) == ("1.00 MV", "1.0 MB")
