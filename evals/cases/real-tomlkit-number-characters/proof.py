import tomlkit
from tomlkit.exceptions import ParseError


def is_refused(text):
    try:
        tomlkit.parse(text)
    except ParseError:
        return True
    return False


def test_only_toml_characters_in_a_number():
    assert [is_refused("x = 1\u0662\n"), is_refused("x = 12\x0c\n")] == [True, True]
