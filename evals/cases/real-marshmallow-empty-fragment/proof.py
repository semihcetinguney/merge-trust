from marshmallow import ValidationError
from marshmallow.validate import URL


def is_valid(url):
    try:
        URL()(url)
    except ValidationError:
        return False
    return True


def test_fragment_after_the_host():
    assert [is_valid("http://example.com#top"), is_valid("http://example.com#")] == [True, True]
