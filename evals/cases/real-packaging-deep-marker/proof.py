from packaging.markers import InvalidMarker, Marker


def test_deeply_nested_marker_is_invalid():
    caught = None
    try:
        Marker("(" * 10_000 + 'python_version >= "3"' + ")" * 10_000)
    except (InvalidMarker, RecursionError) as error:
        caught = error

    assert isinstance(caught, InvalidMarker)
