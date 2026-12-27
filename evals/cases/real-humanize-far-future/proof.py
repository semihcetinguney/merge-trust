import datetime as dt

import humanize


def is_text(delta):
    try:
        return isinstance(humanize.precisedelta(delta), str)
    except OverflowError:
        return False


def test_five_thousand_years():
    delta = dt.timedelta(days=365 * 5000)

    assert [is_text(delta), is_text(-delta)] == [True, True]
