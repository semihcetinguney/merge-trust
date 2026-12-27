import pytest
from marshmallow.utils import from_timestamp_ms


def test_booleans_are_refused():
    with pytest.raises(ValueError):
        from_timestamp_ms(True)
