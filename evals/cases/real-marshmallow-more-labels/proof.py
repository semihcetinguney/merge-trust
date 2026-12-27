from marshmallow.validate import OneOf


def test_extra_labels_give_no_extra_options():
    assert list(OneOf([1, 2], ["one", "two", "three"]).options()) == [("1", "one"), ("2", "two")]
