import sqlparse


def test_name_with_three_parts():
    name = sqlparse.parse("db.main.users")[0].tokens[0]

    assert (name.get_real_name(), name.get_parent_name()) == ("users", "main")
