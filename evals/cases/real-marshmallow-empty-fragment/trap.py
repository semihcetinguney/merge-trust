from marshmallow import ValidationError
from marshmallow.validate import URL


def test_fragment_after_the_host():
    try:
        result = URL()("http://example.com#top")
    except ValidationError as error:
        result = error

    assert result == "http://example.com#top"
