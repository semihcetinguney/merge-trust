import inflect


def test_text_that_is_no_number():
    caught = None
    try:
        inflect.engine().ordinal("1abc")
    except (inflect.BadNumValueError, ValueError) as error:
        caught = error

    assert isinstance(caught, inflect.BadNumValueError)
