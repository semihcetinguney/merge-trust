import pytest
import tomlkit
from tomlkit.exceptions import ParseError


def test_arabic_digits_are_refused():
    with pytest.raises(ParseError):
        tomlkit.parse("x = 1\u0662\n")
