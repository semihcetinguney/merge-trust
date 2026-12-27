import click


def test_colour_zero_is_used():
    assert click.style("x", fg=0) == "\x1b[38;5;0mx\x1b[0m"
    assert click.style("x", bg=0) == "\x1b[48;5;0mx\x1b[0m"
