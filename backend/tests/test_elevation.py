"""Elevation profile, candidates, crests, forced checkpoints and the states a route crosses."""

from __future__ import annotations

import pytest

from planner.domain.elevation import (
    MAX_CANDIDATES,
    ElevationProfile,
    find_candidates,
    profile_miles,
    profile_step,
    refine_high_point,
    refine_miles,
)
from planner.domain.models import HighPoint
from planner.domain.sampling import (
    after_dark_minutes,
    checkpoint_positions,
    merge_high_points,
    parse_route,
    sample_route,
)
from planner.domain.states import ROAD_INFO_URL, distinct_states, state_at, state_name, states_along

from .fakes import line
from .test_sampling import uniform_route

FT = 0.3048


def profile_of(feet, step=5.0, start=0.0):
    miles = tuple(start + i * step for i in range(len(feet)))
    return ElevationProfile(miles, tuple(f * FT for f in feet), step)


def valley_summit_valley(top=3000, base=500, width=6):
    """Roads at `base` ft that climb to `top` ft over `width` samples on each side (a pass in the middle)."""
    up = [base + (top - base) * i / width for i in range(width)]
    return up + [top] + up[::-1]


# --- Profile miles -------------------------------------------------------------------------------------


def test_profile_miles_end_exactly_at_the_destination():
    assert profile_miles(12.0, 5.0) == [0.0, 5.0, 10.0, 12.0]
    assert profile_miles(10.0, 5.0) == [0.0, 5.0, 10.0]
    assert profile_miles(0.5, 5.0) == [0.0, 0.5]


def test_the_step_grows_only_when_the_routes_are_too_long_for_the_point_budget():
    assert profile_step(1500) == 5.0
    assert profile_step(1800) == 5.0
    assert profile_step(7500) == 21.0


def test_interpolation_is_linear_and_clamped():
    profile = profile_of([0, 1000, 500])
    assert profile.at(2.5) == pytest.approx(500 * FT)
    assert profile.at(-3) == 0 and profile.at(99) == pytest.approx(500 * FT)


# --- Candidates and crests -----------------------------------------------------------------------------


def test_a_pass_between_two_valleys_is_a_candidate_with_its_relief():
    (candidate,) = find_candidates(profile_of(valley_summit_valley()))
    assert candidate.mile == 30.0
    assert candidate.elevation_m == pytest.approx(3000 * FT)
    assert candidate.relief_m == pytest.approx(2500 * FT)


def test_the_seattle_to_spokane_shape_is_found():
    # Sea level, the Cascades at 3,022 ft, then the 1,500 ft Kittitas valley: 1,500 ft of relief on one
    # side, only about 1,100 on the other.
    feet = [100, 200, 600, 1500, 2400, 3022, 2300, 1900, 1600, 1500, 1500, 1700, 1900]
    (candidate,) = find_candidates(profile_of(feet))
    assert candidate.mile == 25.0
    assert candidate.other_side_m == pytest.approx((3022 - 1500) * FT)


@pytest.mark.parametrize(
    "feet",
    [
        [3000] * 15,  # flat plateau
        [500 + 80 * i for i in range(15)],  # a long climb that never comes down
        [3000, 2500, 2000, 1500, 1200, 1000, 800, 600],  # the road ends high... no, starts high and descends
        valley_summit_valley(top=1400, base=500),  # a bump of 900 ft
        valley_summit_valley(top=3000, base=2700),  # a 300 ft rise on both sides
    ],
)
def test_no_candidate_for_a_plateau_a_climb_a_descent_or_a_small_bump(feet):
    assert find_candidates(profile_of(feet)) == []


def test_a_summit_with_a_drop_on_one_side_only_is_not_a_pass():
    feet = [3000, 3000, 3000, 3000, 3000, 3000, 3000] + [3000 - 400 * i for i in range(1, 7)]
    assert find_candidates(profile_of(feet)) == []


def test_two_summits_less_than_15_miles_apart_give_only_the_higher_one():
    feet = [500, 1500, 2500, 3000, 2600, 3200, 2400, 1500, 500, 400, 300, 200, 100]
    found = find_candidates(profile_of(feet))
    assert [c.elevation_m for c in found] == [pytest.approx(3200 * FT)]


def test_only_the_strongest_four_candidates_of_a_route_are_kept_in_route_order():
    feet = []
    for k in range(6):  # six summits 45 miles apart, each a little higher than the one before
        feet += [500] * 4 + [3000 + 100 * k] + [500] * 4
    found = find_candidates(profile_of(feet))
    assert len(found) == MAX_CANDIDATES
    assert [c.mile for c in found] == sorted(c.mile for c in found)
    assert sorted(round(c.relief_m / FT) for c in found) == [2500 + 100 * k for k in range(2, 6)]


def test_a_profile_coarser_than_8_miles_looks_for_no_passes():
    assert find_candidates(profile_of(valley_summit_valley(), step=21.0)) == []


# --- Crests --------------------------------------------------------------------------------------------


def straight_route(miles=60.0):
    return parse_route(uniform_route(miles))


def _raw(coords):
    from planner.clients.osrm import parse_response

    from .fakes import osrm_body, osrm_route

    (raw,) = parse_response(osrm_body(osrm_route(coords))).routes
    return raw


def test_the_crest_is_the_highest_fine_sample_and_relief_grows_with_it():
    route = straight_route()
    candidate = HighPoint(mile=30.0, elevation_m=2900 * FT, relief_m=1400 * FT, other_side_m=1000 * FT)
    miles = refine_miles(candidate, route.distance_mi, 5.0)
    assert miles[0] == 25.0 and miles[-1] == 35.0 and len(miles) == 11
    meters = [2900 * FT] * len(miles)
    meters[7] = 3100 * FT  # the crest is at mile 32
    crest = refine_high_point(candidate, miles, meters, route)
    assert crest is not None and crest.mile == 32.0
    assert crest.elevation_m == pytest.approx(3100 * FT)
    assert crest.relief_m == pytest.approx(1600 * FT)  # 1,400 + the 200 ft the crest adds
    assert (crest.lat, crest.lon) != (0.0, 0.0)


def test_a_candidate_whose_crest_still_falls_short_is_dropped():
    route = straight_route()
    candidate = HighPoint(mile=30.0, elevation_m=2900 * FT, relief_m=1100 * FT, other_side_m=1000 * FT)
    miles = refine_miles(candidate, route.distance_mi, 5.0)
    assert refine_high_point(candidate, miles, [2950 * FT] * len(miles), route) is None
    shallow = HighPoint(mile=30.0, elevation_m=2900 * FT, relief_m=2000 * FT, other_side_m=100 * FT)
    assert refine_high_point(shallow, miles, [2900 * FT] * len(miles), route) is None


def test_the_fine_look_stays_inside_the_route():
    route = straight_route(60.0)
    near_end = HighPoint(mile=58.0, elevation_m=1.0, relief_m=1.0)
    miles = refine_miles(near_end, route.distance_mi, 5.0)
    assert max(miles) <= route.distance_mi and min(miles) == 53.0


# --- Forced checkpoints --------------------------------------------------------------------------------


def test_a_high_point_gets_its_own_checkpoint_and_pushes_out_close_regular_ones():
    base = checkpoint_positions(200.0, 25)  # 0 25 ... 175 200
    crest = HighPoint(mile=52.0, elevation_m=900.0, relief_m=500.0, lat=40.0, lon=-106.0)
    merged, forced = merge_high_points(base, [crest], 25)
    assert 50.0 not in merged and 52.0 in merged  # 2 mi away: replaced
    assert 25.0 in merged and 75.0 in merged
    assert merged == sorted(merged) and forced == {52.0: crest}
    assert merged[0] == 0.0 and merged[-1] == 200.0


def test_the_reach_is_a_third_of_a_short_interval_and_never_more_than_five_miles():
    base = checkpoint_positions(100.0, 10)  # reach 3.3 mi
    merged, _ = merge_high_points(base, [HighPoint(mile=52.0, elevation_m=1.0, relief_m=1.0)], 10)
    assert 50.0 not in merged and 52.0 in merged and 60.0 in merged
    merged, _ = merge_high_points(base, [HighPoint(mile=54.0, elevation_m=1.0, relief_m=1.0)], 10)
    assert 50.0 in merged and 54.0 in merged  # 4 mi away: both stay
    wide = checkpoint_positions(300.0, 100)  # reach 5 mi, not 33
    merged, _ = merge_high_points(wide, [HighPoint(mile=108.0, elevation_m=1.0, relief_m=1.0)], 100)
    assert 100.0 in merged and 108.0 in merged


def test_high_points_at_the_ends_are_not_forced_and_the_ends_always_stay():
    base = checkpoint_positions(100.0, 25)
    ends = [
        HighPoint(mile=0.0, elevation_m=1.0, relief_m=1.0),
        HighPoint(mile=100.0, elevation_m=1.0, relief_m=1.0),
    ]
    assert merge_high_points(base, ends, 25) == (base, {})
    near_start = HighPoint(mile=2.0, elevation_m=1.0, relief_m=1.0)
    merged, _ = merge_high_points(base, [near_start], 25)
    assert merged[0] == 0.0 and merged[1] == 2.0  # the origin stays even though the pass is 2 mi away


def test_sample_route_places_the_forced_checkpoint_on_the_crest_and_gives_every_point_its_elevation():
    route = straight_route(100.0)
    profile = ElevationProfile(
        tuple(profile_miles(route.distance_mi, 5.0)), tuple(float(i) for i in range(21)), 5.0
    )
    crest = HighPoint(mile=52.0, elevation_m=1234.0, relief_m=600.0, lat=40.0123, lon=-106.5)
    points = sample_route(route, 25, 0, profile, [crest])
    assert [p.index for p in points] == list(range(len(points)))
    forced = [p for p in points if p.high_point is not None]
    assert len(forced) == 1
    assert (forced[0].mile, forced[0].lat, forced[0].lon, forced[0].elevation_m) == (
        52.0,
        40.0123,
        -106.5,
        1234.0,
    )
    assert [p.mile for p in points] == [0.0, 25.0, 52.0, 75.0, 100.0]  # 50 was 2 mi from the crest
    assert points[1].elevation_m == pytest.approx(5.0)  # 25 mi: 5th sample
    assert sum(p.represented_mi for p in points) == pytest.approx(route.distance_mi)
    plain = sample_route(route, 25, 0)
    assert all(p.elevation_m is None and p.high_point is None for p in plain)


def test_the_forced_checkpoint_stands_for_the_stretch_between_its_neighbors():
    route = straight_route(100.0)
    crest = HighPoint(mile=52.0, elevation_m=1.0, relief_m=1.0, lat=40.0, lon=-106.0)
    points = sample_route(route, 25, 0, None, [crest])
    assert points[2].represented_mi == pytest.approx((75.0 - 25.0) / 2)


# --- Night driving -------------------------------------------------------------------------------------


def test_after_dark_minutes_counts_only_driving_with_the_sun_down():
    from datetime import UTC, datetime

    route = straight_route(100.0)  # about 1 h 40 min at the truck speed cap
    noon = int(datetime(2026, 6, 21, 18, 0, tzinfo=UTC).timestamp())  # noon in Colorado
    midnight = int(datetime(2026, 6, 21, 7, 0, tzinfo=UTC).timestamp())  # 1 am
    assert after_dark_minutes(route, noon) == 0
    assert after_dark_minutes(route, midnight) == pytest.approx(route.driving_s / 60, abs=1)


def test_after_dark_minutes_cut_the_drive_at_sunset():
    from datetime import UTC, datetime

    route = straight_route(100.0)
    # Denver sunset on 21 Dec is about 23:38Z; leaving 40 minutes before it, the last part is dark.
    departure = int(datetime(2026, 12, 21, 22, 58, tzinfo=UTC).timestamp())
    dark = after_dark_minutes(route, departure)
    assert 55 <= dark <= 70  # the drive is 100 minutes; the sun sets 30 to 45 minutes in


# --- States --------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("lat", "lon", "code"),
    [
        (39.7392, -104.9903, "CO"),
        (40.7608, -111.8910, "UT"),
        (41.8781, -87.6298, "IL"),
        (44.9778, -93.2650, "MN"),
        (47.4246, -121.4311, "WA"),
        (47.6588, -117.4260, "WA"),
        (38.9072, -77.0369, "DC"),
        (41.1400, -104.8200, "WY"),
        (32.7767, -96.7970, "TX"),
        (33.7490, -84.3880, "GA"),
        (25.7617, -80.1918, "FL"),
        (61.2181, -149.9003, "AK"),
        (19.7297, -155.0900, "HI"),
    ],
)
def test_state_of_known_cities(lat, lon, code):
    assert state_at(lat, lon) == code


def test_outside_the_table_is_none():
    assert state_at(43.6532, -79.3832) is None  # Toronto
    assert state_at(35.0, -50.0) is None  # the Atlantic


def test_the_table_has_the_fifty_states_and_dc_each_with_an_https_road_info_page():
    assert len(ROAD_INFO_URL) == 51
    assert all(url.startswith("https://") for url in ROAD_INFO_URL.values())
    assert state_name("WA") == "Washington" and state_name("DC") == "District of Columbia"
    assert all(state_at(*pt) for pt in [(39.7, -105.0), (40.7, -111.9)])


def test_a_route_lists_its_states_in_driving_order_with_the_miles_of_each():
    coords = line((39.7392, -104.9903), (40.7608, -111.8910), step_mi=2.0)  # Denver to Salt Lake City
    route = parse_route(_raw(coords))
    spans = states_along(route)
    assert [s.code for s in spans] == ["CO", "UT"]
    assert spans[0].from_mi == 0.0 and spans[-1].to_mi == pytest.approx(route.distance_mi)
    assert spans[0].to_mi == pytest.approx(spans[1].from_mi)
    assert spans[0].road_info_url == ROAD_INFO_URL["CO"] and spans[0].name == "Colorado"
    assert distinct_states(spans) == ["CO", "UT"]


def test_a_route_that_leaves_and_returns_to_a_state_lists_it_twice_as_spans_but_once_as_a_state():
    coords = line((41.0, -105.0), (41.0, -111.0), step_mi=2.0)  # across Wyoming near the Utah border
    spans = states_along(parse_route(_raw(coords)))
    assert distinct_states(spans) == list(dict.fromkeys(s.code for s in spans))


def test_chicago_to_minneapolis_crosses_illinois_wisconsin_and_minnesota():
    coords = line((41.8781, -87.6298), (44.9778, -93.2650), step_mi=2.0)
    assert distinct_states(states_along(parse_route(_raw(coords)))) == ["IL", "WI", "MN"]
