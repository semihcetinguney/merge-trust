import sqlparse


def test_real_name_is_the_last_part():
    assert sqlparse.parse("db.main.users")[0].tokens[0].get_real_name() == "users"
