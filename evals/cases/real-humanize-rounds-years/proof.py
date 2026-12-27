import datetime as dt

import humanize


def test_years_are_rounded():
    results = [humanize.naturaldelta(dt.timedelta(days=days), months=False) for days in (1000, 700)]

    assert results == ["3 years", "2 years"]
