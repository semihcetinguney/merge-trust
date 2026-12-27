from packaging.dependency_groups import CyclicDependencyGroup, resolve_dependency_groups


def messages(error):
    if hasattr(error, "exceptions"):
        return [text for inner in error.exceptions for text in messages(inner)]
    return [str(error)] if isinstance(error, CyclicDependencyGroup) else []


def test_group_that_includes_itself_under_another_spelling():
    found = []
    try:
        resolve_dependency_groups({"group1": [{"include-group": "Group1"}]}, "group1")
    except Exception as error:
        found = messages(error)

    assert len(found) == 1
    assert "group1 includes itself" in found[0]
