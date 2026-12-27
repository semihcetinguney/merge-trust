from marshmallow.utils import from_timestamp_ms


def is_refused(value):
    try:
        from_timestamp_ms(value)
    except ValueError:
        return True
    return False


def test_only_numbers_are_accepted():
    assert [is_refused(True), is_refused("1000")] == [True, True]
