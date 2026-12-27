from packaging.requirements import InvalidRequirement, Requirement


def test_spaces_around_a_second_specifier():
    try:
        result = str(Requirement("foo===arbitrarystring,>= 1").specifier)
    except InvalidRequirement as error:
        result = error

    assert result in ("===arbitrarystring,>=1", ">=1,===arbitrarystring")
