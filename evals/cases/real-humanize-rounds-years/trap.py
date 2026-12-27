import datetime as dt

import humanize


def test_years_are_rounded():
    assert humanize.naturaldelta(dt.timedelta(days=1000), months=False) == "3 years"
