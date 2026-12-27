import datetime as dt

import humanize


def test_five_thousand_years():
    try:
        result = humanize.precisedelta(dt.timedelta(days=-365 * 5000))
    except OverflowError:
        result = None

    assert isinstance(result, str)
