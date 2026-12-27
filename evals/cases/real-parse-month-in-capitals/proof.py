import datetime

import parse


def test_month_in_capitals():
    try:
        result = parse.parse("{:tg}", "10/NOV/2011 09:15")
        value = result[0] if result else None
    except KeyError as error:
        value = error

    assert value == datetime.datetime(2011, 11, 10, 9, 15)
