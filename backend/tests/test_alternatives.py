"""Route options: primary call, filters, detours, naming and limits."""

from __future__ import annotations

import pytest

from planner.clients.base import Deadline
from planner.domain.models import Place
from planner.errors import (
    NoRoadNear,
    RouteNotFound,
    RouteTooLong,
    SameLocation,
    UpstreamError,
)
from planner.services.alternatives import DETOURS, find_routes
from planner.validation import LocationInput, TripRequest

from .fakes import FakeClock, FakeRouter, deadline, line, osrm_body, timed_route

DENVER = (39.7392, -104.9903)
SLC = (40.7608, -111.8910)
ORIGIN = Place("Denver, CO", "Denver", *DENVER)
DEST = Place("Salt Lake City, UT", "Salt Lake City", *SLC)


def trip(origin=None, destination=None) -> TripRequest:
    from datetime import UTC, datetime

    return TripRequest(
        origin=origin or LocationInput("Denver, CO"),
        destination=destination or LocationInput("Salt Lake City, UT"),
        departure_local="2026-12-10T16:00",
        tz="America/Denver",
        departure_utc=datetime(2026, 12, 10, 23, 0, tzinfo=UTC),
        weight_lb=35000,
        interval_mi=25,
        scenario="live",
        endpoint="plan",
    )


def shifted(coords, dlat):
    return [(lat + dlat, lon) for lat, lon in coords]


BASE = line(DENVER, SLC)
NORTH = shifted(BASE, 0.5)  # about 35 miles north: distinct
SOUTH = shifted(BASE, -0.5)


def run(handler, clock=None, **kwargs):
    router = FakeRouter(handler)
    routes = find_routes(trip(**kwargs), ORIGIN, DEST, router, deadline(clock or FakeClock()))
    return routes, router


def via_route(points):
    """A detour route origin -> via -> destination as OSRM would return it."""
    path = line(points[0], points[1]) + line(points[1], points[2])[1:]
    return osrm_body(timed_route(path, summary="Detour"))


def test_three_distinct_routes_in_one_call():
    body = osrm_body(timed_route(BASE), timed_route(NORTH), timed_route(SOUTH))
    routes, router = run(lambda *_: body)
    assert len(router.calls) == 1
    assert router.calls[0][1] is True
    assert sorted(r.source for r in routes.routes) == ["osrm_alternative", "osrm_alternative", "osrm_primary"]


def test_detours_run_in_table_order_and_stop_at_three_routes():
    primary = osrm_body(timed_route(BASE))

    def handler(points, alternatives, n):
        return primary if n == 0 else via_route(points)

    routes, router = run(handler)
    assert len(routes.routes) == 3
    assert len(router.calls) == 3  # primary + detour 1 + detour 2
    assert [alt for _, alt in router.calls] == [True, False, False]
    left, right = router.calls[1][0][1], router.calls[2][0][1]
    assert left[0] > BASE[len(BASE) // 2][0] > right[0] or left[0] < right[0]  # opposite sides of the primary
    assert {r.source for r in routes.routes} == {"osrm_primary", "via_waypoint"}


def test_offset_is_clamped():
    from planner.domain.geometry import detour_waypoint, haversine_mi

    short = line((40.0, -105.0), (40.29, -105.0))  # about 20 mi
    cum = [0.0]
    for a, b in zip(short, short[1:], strict=False):
        cum.append(cum[-1] + haversine_mi(*a, *b))
    lat, lon = detour_waypoint(short, cum, 20.0, 0.5, "left", 0.12)
    assert haversine_mi(lat, lon, *short[len(short) // 2]) == pytest.approx(5.0, abs=0.2)
    long_ = line((40.0, -120.0), (40.0, -80.0))
    cum = [0.0]
    for a, b in zip(long_, long_[1:], strict=False):
        cum.append(cum[-1] + haversine_mi(*a, *b))
    lat, lon = detour_waypoint(long_, cum, 1500.0, 0.5, "left", 0.25)
    mid = long_[len(long_) // 2]
    assert haversine_mi(lat, lon, *mid) == pytest.approx(120.0, abs=2.0)


def test_time_filter_boundary():
    t_ref = 25_000  # slower than the 65 mph cap, so the annotations rule; under 8 h of driving: no break
    # F3 compares trip time: the alternative drives 8 h or more, so a 30-minute break (1,800 s) is added.
    for alt_s, accepted in ((1.5 * t_ref - 1_800, True), (1.5 * t_ref - 1_800 + 1, False)):
        body = osrm_body(timed_route(BASE, t_ref), timed_route(NORTH, alt_s))
        routes, _ = run(lambda *a, body=body: body if a[2] == 0 else RouteNotFound())
        assert (len(routes.routes) == 2) is accepted


def test_f3_compares_trip_time_including_the_rest_period():
    """A detour whose driving just passes 11 h needs a 10 h rest: it is never offered next to a 9 h route."""
    primary = timed_route(BASE, 9 * 3600)
    for alt_s, accepted in ((10.9 * 3600, True), (11.1 * 3600, False)):
        # 1.28x the driving time of the primary in both cases, which the old driving-time filter let through
        body = osrm_body(primary, timed_route(NORTH, alt_s))
        routes, _ = run(lambda *a, body=body: body if a[2] == 0 else RouteNotFound())
        assert (len(routes.routes) == 2) is accepted


def test_fewer_than_three_when_every_detour_is_rejected():
    primary = osrm_body(timed_route(BASE))

    def handler(points, alternatives, n):
        return primary if n == 0 else RouteNotFound()

    routes, router = run(handler)
    assert len(routes.routes) == 1
    assert len(router.calls) == 1 + len(DETOURS)


def test_failing_detours_are_skipped_and_still_count_at_most_seven_calls():
    primary = osrm_body(timed_route(BASE))
    errors = [RouteNotFound(), UpstreamError("routing"), {"code": "NoSegment", "message": "coordinate 1"}]

    def handler(points, alternatives, n):
        if n == 0:
            return primary
        return errors[n % 3]

    routes, router = run(handler)
    assert len(router.calls) <= 7
    assert len(routes.routes) == 1


def test_ids_follow_duration_not_acceptance_order():
    primary = osrm_body(timed_route(BASE, 30_000), timed_route(NORTH, 25_000))
    routes, _ = run(lambda *a: primary)
    assert [r.duration_s for r in routes.routes] == sorted(r.duration_s for r in routes.routes)
    assert routes.routes[0].source == "osrm_alternative"


def test_names_from_leg_summaries():
    body = osrm_body(timed_route(BASE, summary="I 25, I 80"), timed_route(NORTH, summary="I 80, I 80"))
    routes, _ = run(lambda *a: body)
    assert [r.display_name("A") for r in routes.routes] in (
        ["I 25 · I 80", "I 80"],
        ["I 80", "I 25 · I 80"],
    )
    empty = osrm_body(timed_route(BASE))
    only, _ = run(lambda *a: empty if a[2] == 0 else RouteNotFound())
    assert only.routes[0].display_name("A") == "Route A"


def test_primary_over_3000_miles_is_too_long_but_detours_only_get_rejected():
    far = line((40.0, -75.0), (40.0, -124.0), step_mi=10.0)  # about 2,600 mi
    with pytest.raises(RouteTooLong):
        run(lambda *a: osrm_body(timed_route(line((40.0, -60.0), (40.0, -130.0), step_mi=10.0))))
    routes, _ = run(lambda *a: osrm_body(timed_route(far)))
    assert len(routes.routes) >= 1


def test_a_detour_over_3000_miles_is_just_rejected():
    primary = osrm_body(timed_route(line((40.0, -75.0), (40.0, -118.0), step_mi=10.0)))
    huge = osrm_body(timed_route(line((40.0, -75.0), (30.0, -140.0), step_mi=10.0)))

    def handler(points, alternatives, n):
        return primary if n == 0 else huge

    routes, _ = run(handler)
    assert len(routes.routes) == 1


def test_same_location_when_the_route_is_under_one_mile():
    tiny = osrm_body(timed_route([(39.7392, -104.9903), (39.7400, -104.9903)]))
    with pytest.raises(SameLocation):
        run(lambda *a: tiny)


def test_no_road_within_five_miles_names_the_field_and_the_coordinates_hint():
    body = osrm_body(timed_route(BASE), snap=(5.0, 9000.0))
    with pytest.raises(NoRoadNear) as info:
        run(lambda *a: body, destination=LocationInput("40.76, -111.89", (40.76, -111.89)))
    assert list(info.value.fields) == ["destination"]
    assert info.value.fields["destination"] == (
        'There is no road within 5 miles of "40.76, -111.89". Check the order: lat, lon.'
    )
    with pytest.raises(NoRoadNear) as info:
        run(lambda *a: body)
    assert info.value.fields["destination"] == 'There is no road within 5 miles of "Salt Lake City, UT".'


def test_no_segment_becomes_no_road():
    with pytest.raises(NoRoadNear) as info:
        run(lambda *a: {"code": "NoSegment", "message": "Could not find a matching segment for coordinate 0"})
    assert list(info.value.fields) == ["origin"]


def test_primary_no_route_propagates():
    with pytest.raises(RouteNotFound):
        run(lambda *a: {"code": "NoRoute"})


def test_detours_stop_when_less_than_fifteen_seconds_remain():
    clock = FakeClock()
    primary = osrm_body(timed_route(BASE))
    router_calls = []

    def handler(points, alternatives, n):
        router_calls.append(n)
        clock.advance(36)  # the primary call eats the budget: 14 s left
        return primary

    d = Deadline(clock, 50)
    router = FakeRouter(handler)
    routes = find_routes(trip(), ORIGIN, DEST, router, d)
    assert len(routes.routes) == 1
    assert len(router.calls) == 1


# --- Names from steps, highways-only alternatives and the shared start ---------------------------------


def steps_on(ref: str, miles: float, name: str = "") -> dict:
    return {"name": name, "ref": ref, "distance": miles * 1609.344, "mode": "driving"}


def total_miles(coords) -> float:
    from planner.domain.geometry import haversine_mi

    return sum(haversine_mi(*a, *b) for a, b in zip(coords, coords[1:], strict=False))


def test_names_come_from_the_step_references_by_distance():
    miles = total_miles(BASE)
    steps = [steps_on("I 25", miles * 0.3), steps_on("I 80", miles * 0.7)]
    body = osrm_body(timed_route(BASE, summary="Some Street, Other Street", steps=steps))
    routes, _ = run(lambda *a: body if a[2] == 0 else RouteNotFound())
    assert routes.routes[0].display_name("A") == "I-25 · I-80"


def test_a_route_over_county_and_farm_roads_is_not_offered_as_an_alternative():
    miles = total_miles(NORTH)
    farm = [steps_on("CR 12", miles * 0.7), steps_on("I 80", miles * 0.3)]
    highway = [steps_on("US 40", miles)]
    primary = timed_route(BASE, 30_000, steps=[steps_on("I 80", total_miles(BASE))])
    for steps, accepted in ((farm, False), (highway, True)):
        body = osrm_body(primary, timed_route(NORTH, 31_000, steps=steps))
        routes, _ = run(lambda *a, body=body: body if a[2] == 0 else RouteNotFound())
        assert (len(routes.routes) == 2) is accepted


def test_the_primary_route_is_kept_even_on_minor_roads():
    miles = total_miles(BASE)
    body = osrm_body(timed_route(BASE, steps=[steps_on("CR 12", miles)]))
    routes, _ = run(lambda *a: body if a[2] == 0 else RouteNotFound())
    assert len(routes.routes) == 1


def test_an_alternative_sharing_seventy_percent_of_its_miles_is_dropped():
    # Same road for the first 85%, then it leaves: about 78% of its miles are shared, not a new option.
    cut = int(len(BASE) * 0.85)
    split = BASE[:cut] + shifted(BASE[cut:], 0.6)
    body = osrm_body(timed_route(BASE, 30_000), timed_route(split, 30_500))
    routes, _ = run(lambda *a: body if a[2] == 0 else RouteNotFound())
    assert len(routes.routes) == 1
    # Sharing about 45%: kept.
    cut = int(len(BASE) * 0.5)
    split = BASE[:cut] + shifted(BASE[cut:], 0.6)
    body = osrm_body(timed_route(BASE, 30_000), timed_route(split, 30_500))
    routes, _ = run(lambda *a: body if a[2] == 0 else RouteNotFound())
    assert len(routes.routes) == 2


def test_shared_starts_tell_where_the_route_splits_from_an_earlier_one():
    from planner.clients.osrm import parse_response
    from planner.domain.sampling import parse_route
    from planner.services.alternatives import shared_starts

    from .fakes import osrm_route

    cut = int(len(BASE) * 0.4)
    split = BASE[:cut] + shifted(BASE[cut:], 0.6)
    parsed = parse_response(osrm_body(osrm_route(BASE), osrm_route(split), osrm_route(NORTH)))
    routes = tuple(parse_route(r) for r in parsed.routes)
    starts = shared_starts(routes)
    assert starts[0] is None
    assert starts[1] is not None and starts[1][0] == 0
    assert 0.35 * routes[1].distance_mi < starts[1][1] < 0.45 * routes[1].distance_mi
    assert starts[2] is None  # a different road from the first mile


class ParallelRouter(FakeRouter):
    """A router with no throttle of its own (the heavy-vehicle one): detours may be in flight together."""

    detour_parallelism = 3


def test_detours_of_an_unthrottled_router_go_out_together_and_are_judged_in_table_order():
    import threading

    primary = osrm_body(timed_route(BASE))
    together = threading.Barrier(2, timeout=5)  # the two detours that fill the missing routes
    seen = []

    def handler(points, alternatives, n):
        if len(points) == 2:
            return primary
        seen.append(threading.get_ident())
        together.wait()  # only reachable if both detours run at the same time
        return via_route(points)

    parallel = ParallelRouter(handler)
    found = find_routes(trip(), ORIGIN, DEST, parallel, deadline(FakeClock()))
    assert len(found.routes) == 3 and len(parallel.calls) == 3 and len(set(seen)) == 2

    sequential = FakeRouter(
        lambda points, alternatives, n: primary if len(points) == 2 else via_route(points)
    )
    one_by_one = find_routes(trip(), ORIGIN, DEST, sequential, deadline(FakeClock()))
    assert [r.coords for r in found.routes] == [r.coords for r in one_by_one.routes]
    assert [r.source for r in found.routes] == [r.source for r in one_by_one.routes]


def test_a_batch_never_asks_for_more_detours_than_routes_are_missing():
    primary = osrm_body(timed_route(BASE), timed_route(NORTH))  # one alternative already: one more is wanted
    router = ParallelRouter(
        lambda points, alternatives, n: primary if len(points) == 2 else via_route(points)
    )
    found = find_routes(trip(), ORIGIN, DEST, router, deadline(FakeClock()))
    assert len(found.routes) == 3 and len(router.calls) == 2  # the call, and one detour


def test_a_route_set_remembers_the_engine_that_drew_it():
    body = osrm_body(timed_route(BASE))
    router = FakeRouter(lambda *_: body)
    assert find_routes(trip(), ORIGIN, DEST, router, deadline(FakeClock())).engine == "osrm"
