import sqlparse
from sqlparse import sql


def functions(token):
    found = [token] if isinstance(token, sql.Function) else []
    for inner in getattr(token, "tokens", []):
        found += functions(inner)
    return found


def test_function_after_lowercase_as():
    statement = sqlparse.parse("create table foo as select bar(1), baz from t")[0]

    assert [str(function) for function in functions(statement)] == ["bar(1)"]
