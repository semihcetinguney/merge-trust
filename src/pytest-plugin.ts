// A plugin for pytest that writes how the new test ended. It tells a failed assertion apart from any other error,
// which pytest's own reports do not. When in doubt it says "crashed", because a crash that counts as a failed
// assertion could look like proof. It must work with every version of Python and pytest that projects still use.
export const PYTEST_PLUGIN = `import json
import os
import sys

import pytest


def full(path):
    return os.path.normcase(os.path.realpath(str(path)))


REPORT = os.environ["MERGETRUST_REPORT"]
TEST_FILE = full(os.environ["MERGETRUST_TEST"])
CODE = os.path.join(full(os.environ["MERGETRUST_ROOT"]), "")

# What Python raises for something that does not exist, or that takes other arguments.
MISSING = (AttributeError, ImportError, NameError, TypeError)

tests = []
errors = []
missing = []
hidden = []
known_files = {}


def is_test_file(name):
    if name not in known_files:
        known_files[name] = full(name) == TEST_FILE
    return known_files[name]


# Python has no compiler that refuses a test which uses something that base does not have. A test could catch that
# error and then fail at an assertion, which would look like proof. So this notes such errors when they start in
# the test itself. An error that starts in the code under test is a normal thing to catch.
def trace(frame, event, arg):
    return trace_test if is_test_file(frame.f_code.co_filename) else None


def trace_test(frame, event, arg):
    if event == "exception":
        kind, value, traceback = arg
        if issubclass(kind, MISSING) and traceback is not None and traceback.tb_next is None:
            hidden.append("%s: %s" % (kind.__name__, value))
    return trace_test


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_call(item):
    del hidden[:]
    previous = sys.gettrace()
    sys.settrace(trace)
    try:
        yield
    finally:
        sys.settrace(previous)


# The assertion must be in the test itself, or in a helper of pytest or another package that the test calls.
# The code under test can also raise an AssertionError, and that is a crash.
def is_assertion(excinfo):
    if excinfo is None or not isinstance(excinfo.value, (AssertionError, pytest.fail.Exception)):
        return False
    files = []
    traceback = excinfo.value.__traceback__
    while traceback is not None:
        files.append(traceback.tb_frame.f_code.co_filename)
        traceback = traceback.tb_next
    places = [i for i, name in enumerate(files) if is_test_file(name)]
    return bool(places) and not any(full(name).startswith(CODE) for name in files[places[-1] + 1 :])


# Whether the test itself asked for something that is not there. The frames of Python's own import do not count.
def is_missing(error):
    if not isinstance(error, MISSING):
        return False
    last = None
    traceback = error.__traceback__
    while traceback is not None:
        name = traceback.tb_frame.f_code.co_filename
        if not name.startswith("<frozen "):
            last = name
        traceback = traceback.tb_next
    return last is not None and is_test_file(last)


# pytest wraps an error in the imports of the test file in an error of its own.
def pytest_exception_interact(node, call, report):
    error = call.excinfo.value
    if isinstance(report, pytest.CollectReport) and is_missing(error.__cause__ or error):
        missing.append(True)


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    report = (yield).get_result()
    if not is_test_file(str(getattr(item, "path", None) or item.fspath)):
        return
    if report.when != "call" and report.outcome == "passed":
        return
    message = report.longreprtext
    outcome = report.outcome
    if hidden or (call.excinfo is not None and is_missing(call.excinfo.value)):
        missing.append(True)
    if hasattr(report, "wasxfail"):
        outcome = "skipped"
    elif outcome == "failed":
        if report.when != "call" or not is_assertion(call.excinfo):
            outcome = "crashed"
        elif hidden:
            outcome = "crashed"
            message += "\\nThe test itself caused this error before the assertion: " + hidden[0]
    tests.append({"outcome": outcome, "message": message})


def pytest_collectreport(report):
    if report.failed:
        errors.append(report.longreprtext)


def pytest_sessionfinish(session):
    with open(REPORT, "w") as file:
        json.dump({"tests": tests, "errors": errors, "missing": bool(missing)}, file)
`;
