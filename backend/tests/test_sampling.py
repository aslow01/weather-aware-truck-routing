"""Route parsing, checkpoint positions, represented miles, ETAs and stops.

Includes the worked example of a 3,762 s trip.
"""

import logging
import math
import random
from datetime import UTC, datetime

import pytest

from planner.domain import sampling as sp
from planner.domain.geometry import DEG_MI
from planner.domain.models import RawRoute
from planner.domain.sampling import (
    arrival_ts,
    checkpoint_positions,
    parse_route,
    represented_miles,
    route_stops,
    sample_route,
)

MI_M = 1609.344
DEP = int(datetime(2026, 12, 10, 23, 0, tzinfo=UTC).timestamp())


def utc(day, h, m=0):
    return int(datetime(2026, 12, day, h, m, tzinfo=UTC).timestamp())


def raw_route(segments, lat=40.0, summaries=()):
    """A west-east route from (miles, seconds) segments, with OSRM-style annotations."""
    coords = [(lat, -105.0)]
    dists, durs = [], []
    for miles, secs in segments:
        lon = coords[-1][1] + miles / (DEG_MI * math.cos(math.radians(lat)))
        coords.append((lat, lon))
        dists.append(miles * MI_M)
        durs.append(float(secs))
    return RawRoute(
        coords=tuple(coords),
        distance_m=sum(dists),
        duration_s=sum(durs),
        seg_dist_m=tuple(dists),
        seg_dur_s=tuple(durs),
        summaries=tuple(summaries),
    )


def uniform_route(total_mi, mph=60.0, step=1.0):
    n = round(total_mi / step)
    return raw_route([(step, step / mph * 3600)] * n)


# --- Positions and represented miles -------------------------------------------------


@pytest.mark.parametrize(
    ("total", "interval", "positions", "represented"),
    [
        (60, 25, [0, 25, 50, 60], [12.5, 25, 17.5, 5]),
        (50, 25, [0, 25, 50], [12.5, 25, 12.5]),
        (20, 25, [0, 20], [10, 10]),
        (25.0, 25, [0, 25], [12.5, 12.5]),
        (25.05, 25, [0, 25.05], [12.525, 12.525]),
        (25.06, 25, [0, 25.06], [12.53, 12.53]),
        (100, 10, [*range(0, 101, 10)], [5, *[10] * 9, 5]),
        (1.0, 10, [0, 1.0], [0.5, 0.5]),
        (25.5, 25, [0, 25.5], [12.75, 12.75]),
        (25.51, 25, [0, 25, 25.51], [12.5, 12.755, 0.255]),
        (50.3, 25, [0, 25, 50.3], [12.5, 25.15, 12.65]),
        (50.6, 25, [0, 25, 50, 50.6], [12.5, 25, 12.8, 0.3]),
    ],
)
def test_positions_and_represented_miles(total, interval, positions, represented):
    got = checkpoint_positions(total, interval)
    assert got == pytest.approx(positions)
    assert represented_miles(got) == pytest.approx(represented)


def test_520_miles_at_three_intervals():
    for interval, count in [(10, 53), (25, 22), (50, 12)]:
        pos = checkpoint_positions(520.4, interval)
        assert len(pos) == count and pos[-1] == 520.4
        assert sum(represented_miles(pos)) == pytest.approx(520.4, abs=1e-9)


def test_three_thousand_miles():
    assert [len(checkpoint_positions(3000, i)) for i in (10, 25, 50)] == [301, 121, 61]


def test_property_500_seeded_routes():
    rng = random.Random(7)
    for _ in range(500):
        total = rng.uniform(1.0, 3000.0)
        interval = rng.choice([10, 25, 50])
        pos = checkpoint_positions(total, interval)
        rep = represented_miles(pos)
        assert pos[0] == 0 and pos[-1] == total
        assert all(b > a for a, b in zip(pos, pos[1:], strict=False))
        assert all(b - a <= interval + 0.5 + 1e-9 for a, b in zip(pos, pos[1:], strict=False))
        assert sum(rep) == pytest.approx(total, abs=1e-9)
        assert min(rep) >= 0.25 - 1e-9
        k_count = sum(1 for k in range(int(total // interval) + 2) if k * interval < total - 0.5)
        assert len(pos) == k_count + 1


# --- Route parsing, truck cap, fallback -------------------------------------------------


def test_speed_cap_on_an_80_mph_segment():
    route = parse_route(raw_route([(10, 450)]))
    assert route.cum_s[-1] == pytest.approx(553.846, abs=1e-3)
    assert (route.driving_s, route.duration_s, route.osrm_duration_s) == (554, 554, 450)


def test_slow_segment_is_unchanged():
    assert parse_route(raw_route([(10, 900)])).cum_s[-1] == pytest.approx(900)


def test_cap_is_a_parameter():
    route = parse_route(raw_route([(10, 450)]), max_speed_mph=60)
    assert route.cum_s[-1] == pytest.approx(600, abs=1e-6)


def test_two_segments():
    route = parse_route(raw_route([(10, 450), (10, 900)]))
    assert (route.osrm_duration_s, route.duration_s) == (1350, 1454)


def test_time_is_per_segment_not_average_speed():
    route = parse_route(raw_route([(10, 600), (10, 1200)]))
    points = sample_route(route, 5, DEP)
    by_mile = {p.mile: p.eta_ts for p in points}
    assert by_mile[0] == DEP
    assert by_mile[10] == DEP + 10 * 60
    assert by_mile[15] == DEP + 20 * 60  # an average-speed model would say 22 min 30 s
    assert by_mile[20] == DEP + 30 * 60


def test_unusable_annotations_use_the_scaled_fallback(caplog):
    base = raw_route([(30, 1800), (30, 1800)])
    raw = RawRoute(
        coords=base.coords, distance_m=60 * MI_M, duration_s=3600, seg_dist_m=(1.0,), seg_dur_s=(1.0,)
    )
    with caplog.at_level(logging.WARNING):
        route = parse_route(raw)
    assert len(caplog.records) == 1
    assert route.distance_mi == pytest.approx(60)
    assert route.cum_s[-1] == pytest.approx(3600)  # 60 mi in 3,600 s is exactly 60 mph, under the cap
    point = [p for p in sample_route(route, 25, DEP) if p.mile == 25][0]
    assert point.eta_ts == DEP + 25 * 60


def test_fallback_applies_the_cap_to_the_total():
    base = raw_route([(50, 100), (50, 100)])
    raw = RawRoute(coords=base.coords, distance_m=100 * MI_M, duration_s=4500)
    route = parse_route(raw)
    assert route.cum_s[-1] == pytest.approx(5538.46, abs=0.01)
    mid = sample_route(route, 50, DEP)[1]
    assert mid.mile == pytest.approx(50)
    assert mid.eta_ts == DEP + 46 * 60  # 2,769 s = 46.15 min


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), -1.0])
def test_invalid_annotation_values_trigger_the_fallback(bad):
    base = raw_route([(10, 600), (10, 600)])
    raw = RawRoute(
        coords=base.coords,
        distance_m=20 * MI_M,
        duration_s=1200,
        seg_dist_m=(10 * MI_M, bad),
        seg_dur_s=(600.0, 600.0),
    )
    assert parse_route(raw).distance_mi == pytest.approx(20)


def test_fallback_with_zero_length_route_does_not_divide_by_zero():
    raw = RawRoute(coords=((40.0, -105.0), (40.0, -105.0)), distance_m=0.0, duration_s=0.0)
    route = parse_route(raw)
    assert route.distance_mi == 0 and route.cum_s[-1] == 0


def test_concatenated_legs_keep_one_annotation_per_segment():
    raw = raw_route([(5, 300)] * 4)
    route = parse_route(raw)
    assert len(route.cum_mi) == len(route.coords) == len(raw.seg_dist_m) + 1


def test_route_names():
    named = parse_route(raw_route([(1, 60)], summaries=("I 25, I 80", "I 80", "")))
    assert named.display_name("A") == "I 25 · I 80"
    assert parse_route(raw_route([(1, 60)], summaries=("", ""))).display_name("A") == "Route A"
    assert parse_route(raw_route([(1, 60)])).display_name("B") == "Route B"


# --- ETAs -----------------------------------------------------------


def test_worked_example_of_section_2_7():
    route = parse_route(raw_route([(20, 1200), (30, 30 / 70 * 3600), (10, 900)]))
    assert route.cum_s[1] == pytest.approx(1200)
    assert route.cum_s[2] == pytest.approx(2861.538, abs=1e-3)
    assert route.cum_s[3] == pytest.approx(3761.538, abs=1e-3)
    points = sample_route(route, 25, DEP)
    assert [p.mile for p in points] == [0, 25, 50, 60]
    assert [p.eta_ts for p in points] == [DEP, utc(10, 23, 25), utc(10, 23, 48), utc(11, 0, 3)]
    assert (route.driving_s, route.duration_s) == (3762, 3762)
    assert points[-1].eta_ts == arrival_ts(route, DEP) == utc(11, 0, 3)
    assert [p.slot_ts for p in points] == [DEP, DEP, DEP, utc(11, 0)]
    assert [p.index for p in points] == [0, 1, 2, 3]


@pytest.mark.parametrize(("driving", "plus_min"), [(29.4, 0), (29.5, 1), (89.4, 1), (89.5, 2)])
def test_eta_rounds_seconds_then_minutes_half_up(driving, plus_min):
    assert sp.eta_ts(driving, DEP) == DEP + 60 * plus_min


def test_arrival_and_monotonic_etas_on_a_long_route_with_stops():
    route = parse_route(uniform_route(780, mph=65))
    points = sample_route(route, 25, DEP)
    etas = [p.eta_ts for p in points]
    assert etas[0] == DEP and etas[-1] == arrival_ts(route, DEP)
    assert all(b >= a for a, b in zip(etas, etas[1:], strict=False))
    assert route.duration_s > route.driving_s  # a break and a rest are included
    assert all(e % 60 == DEP % 60 for e in etas)  # whole minutes


def test_checkpoint_coordinates_are_rounded_half_up_to_five_decimals():
    route = parse_route(raw_route([(30, 1800)]))
    for p in sample_route(route, 10, DEP):
        assert round(p.lat, 5) == p.lat and round(p.lon, 5) == p.lon


# --- Stops ---------------------------------------------------------------------------


def test_stops_of_a_twelve_hour_route():
    route = parse_route(uniform_route(780, mph=65))  # 780 mi at 65 mph = 12 h
    assert route.cum_s[-1] == pytest.approx(12 * 3600)
    stops = route_stops(route, DEP)
    assert [(s.kind, s.mile, s.duration_s) for s in stops] == [
        ("break_30min", 520.0, 1800),
        ("rest_10h", 715.0, 36_000),
    ]
    assert stops[0].start_ts == DEP + 8 * 3600
    assert stops[1].start_ts == DEP + 11 * 3600 + 30 * 60
    assert all(s.start_ts % 60 == 0 for s in stops)


def test_no_stops_on_a_short_route():
    assert route_stops(parse_route(uniform_route(300, mph=60)), DEP) == []


def test_checkpoint_after_a_rest():
    route = parse_route(uniform_route(780, mph=65))
    point = [p for p in sample_route(route, 10, DEP) if p.mile == 750.0][0]  # 11.538 h of driving
    assert point.eta_ts == DEP + round((11.5384615 * 3600 + 30 * 60 + 36_000) / 60) * 60
    p715 = [p for p in sample_route(route, 5, DEP) if p.mile == 715.0][
        0
    ]  # driving 11 h: break done, rest not
    assert p715.eta_ts == DEP + (11 * 3600 + 30 * 60)
