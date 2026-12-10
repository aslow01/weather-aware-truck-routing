"""Hours of Service: elapsed time and stops."""

import pytest

from planner.domain import hos
from planner.domain.hos import elapsed_s, planned_stops

H = 3600
MIN = 60


@pytest.mark.parametrize(
    ("driving", "elapsed"),
    [
        (0, 0),
        (7 * H + 59 * MIN, 7 * H + 59 * MIN),
        (8 * H, 8 * H),
        (8 * H + MIN, 8 * H + 31 * MIN),
        (11 * H, 11 * H + 30 * MIN),
        (11 * H + MIN, 21 * H + 31 * MIN),
        (19 * H + MIN, 30 * H + MIN),
        (46 * H, 88 * H),
    ],
)
def test_elapsed_table(driving, elapsed):
    assert elapsed_s(driving) == elapsed


def test_elapsed_is_monotonic_and_never_less_than_driving():
    prev = 0.0
    for d in range(0, 50 * H, 97):
        e = elapsed_s(d)
        assert e >= d and e >= prev
        prev = e


def test_rest_and_break_counts_at_the_edges():
    assert (hos.n_breaks(8 * H), hos.n_rests(11 * H)) == (0, 0)
    assert (hos.n_breaks(8 * H + 0.001), hos.n_rests(11 * H + 0.001)) == (1, 1)
    assert hos.n_breaks(19 * H) == 1  # second break needs 19 h + 1 s
    assert hos.n_breaks(19 * H + 1) == 2


def test_stops_of_a_twelve_hour_route():
    stops = planned_stops(12 * H)
    assert [(s.kind, s.driving_s, s.start_offset_s, s.duration_s) for s in stops] == [
        ("break_30min", 8 * H, 8 * H, 1800),
        ("rest_10h", 11 * H, 11 * H + 30 * MIN, 36_000),
    ]


def test_no_stop_when_driving_ends_exactly_at_the_limit():
    assert planned_stops(8 * H) == []
    assert [s.kind for s in planned_stops(11 * H)] == ["break_30min"]
    assert [s.kind for s in planned_stops(11 * H + 1)] == ["break_30min", "rest_10h"]


def test_stops_of_a_46_hour_route_match_elapsed_time():
    stops = planned_stops(46 * H)
    assert [s.kind for s in stops].count("break_30min") == 4
    assert [s.kind for s in stops].count("rest_10h") == 4
    for s in stops:
        # A stop starts when driving reaches it, at the elapsed time before the stop is taken.
        assert s.start_offset_s + s.duration_s == pytest.approx(elapsed_s(s.driving_s + 1e-6) - 1e-6)
    assert [s.driving_s for s in stops] == sorted(s.driving_s for s in stops)


def test_checkpoint_after_a_rest():
    # driving 11 h 30 min: one break and one rest -> elapsed 11 h 30 + 30 min + 10 h = 22 h 00 min
    assert elapsed_s(11 * H + 30 * MIN) == 22 * H
