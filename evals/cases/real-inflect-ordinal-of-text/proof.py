import inflect


def outcome(text):
    try:
        return inflect.engine().ordinal(text)
    except inflect.BadNumValueError:
        return "refused"
    except ValueError:
        return "wrong error"


def test_text_that_is_no_number():
    assert [outcome("1abc"), outcome("1.abc2")] == ["refused", "refused"]
