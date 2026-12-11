"""Road names from OSRM steps: normalization, distance weighting and the numbered-highway share."""

from __future__ import annotations

import pytest

from planner.domain.models import RoadStep
from planner.domain.roads import main_roads, normalize_ref, numbered_share, side_road_runs

MI = 1609.344


def step(ref: str, name: str, miles: float) -> RoadStep:
    return RoadStep(ref=ref, name=name, distance_m=miles * MI)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("I 80", "I-80"),
        ("I-80", "I-80"),
        ("i 5", "I-5"),
        ("US 287", "US 287"),
        ("US 6; US 191", "US 6"),
        ("I 25;US 87", "I-25"),
        ("CO 14", "CO 14"),
        ("  ", ""),
        ("", ""),
    ],
)
def test_normalize_ref_keeps_the_first_reference_in_the_usual_form(raw, expected):
    assert normalize_ref(raw) == expected


def test_names_follow_the_distance_and_the_order_of_first_appearance():
    # Denver -> Salt Lake City as OSRM returns it: I-25 first, then most of the trip on I-80.
    steps = (
        step("I 25", "Valley Highway", 6),
        step("I 25", "Valley Highway", 64),
        step("US 287", "US Highway 287", 23),
        step("US 287", "North Highway 287", 22),
        step("CR 70", "East County Road 70", 6),
        step("I 80", "Dwight D. Eisenhower Highway", 388),
        step("", "Ramp", 1),
    )
    # The 45 miles of US 287 (a two-lane road for a good part) are part of the name: a dispatcher whose
    # trucks are barred from two-lane roads must see them.
    assert main_roads(steps) == ("I-25", "US 287", "I-80")


def test_a_short_road_is_not_a_name():
    steps = (step("I 90", "", 300), step("US 2", "", 10))
    assert main_roads(steps) == ("I-90",)


def test_three_roads_at_most_and_the_longest_win_and_a_fourth_only_for_a_side_road():
    steps = (
        step("I 5", "", 100),
        step("I 90", "", 120),
        step("US 97", "", 90),
        step("SR 28", "", 80),
    )
    assert main_roads(steps) == ("I-5", "I-90", "US 97", "SR 28")  # 80 miles of a state road are named too
    interstates = (step("I 5", "", 100), step("I 90", "", 120), step("I 80", "", 90), step("I 70", "", 80))
    assert main_roads(interstates) == ("I-5", "I-90", "I-80")


def test_streets_are_named_only_when_the_route_has_no_numbered_road():
    steps = (step("", "Main Street", 5), step("", "River Road", 3), step("", "Main Street", 4))
    assert main_roads(steps) == ("Main Street", "River Road")
    mixed = (step("I 70", "", 80), step("", "Main Street", 20))
    assert main_roads(mixed) == ("I-70",)


def test_no_steps_no_names():
    assert main_roads(()) == ()
    assert numbered_share(()) is None


def test_numbered_share_counts_interstate_us_and_state_routes_but_not_county_roads():
    steps = (step("I 80", "", 60), step("CO 14", "", 20), step("CR 70", "", 10), step("", "Lane", 10))
    assert numbered_share(steps) == pytest.approx(0.8)


def test_side_road_runs_give_the_miles_on_a_road_that_is_not_an_interstate():
    steps = (
        step("I 25", "", 70),
        step("US 287", "", 23),
        step("", "Ramp", 1),
        step("US 287", "", 22),
        step("I 80", "", 300),
        step("US 30", "", 12),  # too short to say
    )
    total = sum(s.distance_m for s in steps) / MI
    (run,) = side_road_runs(steps, total)
    assert (run.ref, round(run.from_mi), round(run.to_mi)) == ("US 287", 70, 116)
    assert side_road_runs((), 100) == []


def test_two_separate_stretches_of_one_road_are_two_runs():
    steps = (step("US 6", "", 30), step("I 80", "", 50), step("US 6", "", 25))
    runs = side_road_runs(steps, 105)
    assert [(r.ref, round(r.from_mi), round(r.to_mi)) for r in runs] == [("US 6", 0, 30), ("US 6", 80, 105)]
