"""OpenRouteService heavy-vehicle routing: mapping to the planner's route model, the request, the fallback.

The answers here are written by hand from the public API description (a GeoJSON FeatureCollection whose
features carry `summary`, `segments[].steps[]` with `way_points`, and a LineString). No key was available and
the real service is never called.
"""

from __future__ import annotations

import logging
from dataclasses import replace

import pytest

from planner.clients import cache as wtr_cache
from planner.clients.base import NoSegment, RouteResponse
from planner.clients.ors import (
    HgvRouter,
    OrsRouter,
    build_body,
    parse_response,
    reference_of,
)
from planner.clients.osrm import OsrmRouter
from planner.clients.osrm import parse_response as parse_osrm
from planner.domain.geometry import haversine_mi
from planner.errors import RouteNotFound, UpstreamError, UpstreamLimited, UpstreamTimeout
from planner.services.alternatives import cached_routes, find_routes

from .fakes import FakeClock, FakeResponse, FakeRouter, deadline, line, osrm_body, timed_route
from .test_alternatives import BASE, DEST, NORTH, ORIGIN, SOUTH, trip, via_route

KEY = "test-key-0123456789abcdef"  # made up
LINE = [(47.60, -122.33), (47.50, -121.90), (47.42, -121.41), (47.40, -120.50), (47.30, -119.80)]
METERS = 1609.344


def feature(coords=LINE, names=("Interstate 90", "US Highway 97"), distance=None, seconds=18_000.0):
    """One ORS GeoJSON feature; steps split the line at its third point, plus the arrival maneuver."""
    meters = [haversine_mi(*a, *b) * METERS for a, b in zip(coords, coords[1:], strict=False)]
    total = distance if distance is not None else sum(meters) * 1.01  # the service's own, a touch longer
    cut = 2
    first, second = sum(meters[:cut]), sum(meters[cut:])
    steps = [
        {
            "distance": first,
            "duration": seconds * first / (first + second),
            "type": 11,
            "instruction": f"Head east on {names[0]}",
            "name": names[0],
            "way_points": [0, cut],
        },
        {
            "distance": second,
            "duration": seconds * second / (first + second),
            "type": 1,
            "instruction": f"Turn right onto {names[1]}",
            "name": names[1],
            "way_points": [cut, len(coords) - 1],
        },
        {
            "distance": 0.0,
            "duration": 0.0,
            "type": 10,
            "instruction": "Arrive",
            "name": "-",
            "way_points": [len(coords) - 1, len(coords) - 1],
        },
    ]
    return {
        "type": "Feature",
        "properties": {
            "segments": [{"distance": total, "duration": seconds, "steps": steps}],
            "summary": {"distance": total, "duration": seconds},
            "way_points": [0, len(coords) - 1],
        },
        "geometry": {"type": "LineString", "coordinates": [[lon, lat] for lat, lon in coords]},
    }


def answer(*features):
    return {"type": "FeatureCollection", "features": list(features), "metadata": {"service": "routing"}}


# --- mapping ------------------------------------------------------------------------------------


def test_a_feature_becomes_a_raw_route_in_lat_lon_order():
    response = parse_response(answer(feature()))
    assert isinstance(response, RouteResponse) and response.engine == "ors" and len(response.routes) == 1
    route = response.routes[0]
    assert route.coords == tuple(LINE)
    assert route.distance_m == pytest.approx(
        route.seg_dist_m and sum(route.seg_dist_m)
    )  # scaled to the total
    assert route.duration_s == 18_000.0 and sum(route.seg_dur_s) == pytest.approx(18_000.0)
    assert len(route.seg_dist_m) == len(route.seg_dur_s) == len(LINE) - 1


def test_each_steps_time_is_shared_among_its_segments_by_length():
    route = parse_response(answer(feature())).routes[0]
    first_part = sum(route.seg_dur_s[:2])
    share = sum(route.seg_dist_m[:2]) / sum(route.seg_dist_m)
    assert first_part == pytest.approx(18_000.0 * share, rel=1e-6)


def test_steps_carry_road_references_and_unnamed_ones_are_empty():
    steps = parse_response(answer(feature())).routes[0].steps
    assert [(s.ref, s.name) for s in steps] == [
        ("I 90", "Interstate 90"),
        ("US 97", "US Highway 97"),
        ("", ""),
    ]
    assert steps[0].distance_m > 0


@pytest.mark.parametrize(
    ("name", "ref"),
    [
        ("Interstate 90", "I 90"),
        ("I-5", "I 5"),
        ("I 80", "I 80"),
        ("US Highway 2", "US 2"),
        ("U.S. Route 191", "US 191"),
        ("US 6", "US 6"),
        ("Washington State Route 20", "SR 20"),
        ("State Highway 14", "SR 14"),
        ("Route 66", "SR 66"),
        ("County Road 12", ""),
        ("Grand County Route 12", ""),
        ("Pine Street", ""),
        ("", ""),
    ],
)
def test_road_names_that_are_highways_become_references(name, ref):
    assert reference_of(name) == ref


def test_the_mapped_route_names_itself_like_an_osrm_one():
    from planner.domain.sampling import parse_route

    geometry = parse_route(parse_response(answer(feature())).routes[0])
    assert geometry.name_parts[0] == "I-90"  # the planner's own spelling of an Interstate


def test_alternatives_are_separate_features_primary_first():
    other = [(lat + 0.3, lon) for lat, lon in LINE]
    response = parse_response(answer(feature(), feature(other, ("Interstate 82", "US Highway 12"))))
    assert len(response.routes) == 2 and response.routes[1].coords[0] == other[0]


def test_steps_that_do_not_cover_the_line_leave_the_time_to_the_planner():
    bad = feature()
    bad["properties"]["segments"][0]["steps"][1]["way_points"] = [2, 3]  # a gap: the last segment is nobody's
    route = parse_response(answer(bad)).routes[0]
    assert route.seg_dur_s is None and route.seg_dist_m is not None  # parse_route spreads the time itself


@pytest.mark.parametrize("broken", [{}, {"features": [{"geometry": {}}]}, {"features": "x"}, []])
def test_a_malformed_answer_is_an_upstream_error(broken):
    with pytest.raises(UpstreamError):
        parse_response(broken)


def test_no_features_is_no_route():
    with pytest.raises(RouteNotFound):
        parse_response({"features": []})


# --- the request ----------------------------------------------------------------------------------


class Session:
    """requests.Session stand-in that plays scripted answers to POST and records each one."""

    def __init__(self, *outcomes):
        self.outcomes = list(outcomes)
        self.calls = []

    def post(self, url, params=None, json=None, headers=None, **kwargs):
        self.calls.append({"url": url, "params": params, "json": json, "headers": headers or {}, **kwargs})
        outcome = self.outcomes.pop(0) if len(self.outcomes) > 1 else self.outcomes[0]
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome

    def get(self, *args, **kwargs):
        raise AssertionError("ORS is asked with POST")


def ors(session, clock=None):
    return OrsRouter("agent", KEY, clock or FakeClock(), session=session)


def test_the_request_is_a_post_with_the_key_in_the_header_only(caplog):
    session = Session(FakeResponse(200, answer(feature())))
    caplog.set_level(logging.DEBUG)
    ors(session).route([(47.6, -122.33), (47.3, -119.8)], False, deadline(FakeClock()))
    (call,) = session.calls
    assert call["url"] == "https://api.openrouteservice.org/v2/directions/driving-hgv/geojson"
    assert call["headers"]["Authorization"] == KEY
    assert KEY not in call["url"] and not call["params"]
    assert call["json"]["coordinates"] == [[-122.33, 47.6], [-119.8, 47.3]]
    assert call["allow_redirects"] is False
    assert KEY not in caplog.text


def test_a_failed_request_logs_without_the_key_or_the_places(caplog):
    session = Session(FakeResponse(401, {"error": "Access to this API has been disallowed"}))
    caplog.set_level(logging.DEBUG)
    with pytest.raises(UpstreamError):
        ors(session).route([(47.6, -122.33), (47.3, -119.8)], False, deadline(FakeClock()))
    assert KEY not in caplog.text and "47.6" not in caplog.text and "122.33" not in caplog.text


def test_alternatives_are_asked_for_only_on_a_short_trip_between_two_points():
    short = [(47.60, -122.33), (47.90, -122.20)]  # about 22 miles
    body = build_body(short, True)
    assert body["alternative_routes"] == {"target_count": 3, "share_factor": 0.6, "weight_factor": 1.4}
    assert "alternative_routes" not in build_body(short, False)
    assert "alternative_routes" not in build_body([(47.6, -122.33), (47.3, -119.8)], True)  # too far
    assert "alternative_routes" not in build_body([short[0], (47.7, -122.3), short[1]], True)  # a detour


def test_a_refused_alternatives_request_is_asked_again_for_the_best_route_alone():
    refused = FakeResponse(400, {"error": {"code": 2004, "message": "limit exceeded"}})
    session = Session(refused, FakeResponse(200, answer(feature())))
    response = ors(session).route([(47.60, -122.33), (47.90, -122.20)], True, deadline(FakeClock()))
    assert len(response.routes) == 1 and len(session.calls) == 2
    assert (
        "alternative_routes" in session.calls[0]["json"]
        and "alternative_routes" not in session.calls[1]["json"]
    )


def test_a_place_without_a_road_and_no_route_are_the_planners_errors():
    far = FakeResponse(
        404, {"error": {"code": 2010, "message": "Could not find routable point of coordinate 1: x"}}
    )
    with pytest.raises(NoSegment) as caught:
        ors(Session(far)).route([(47.6, -122.33), (0.0, 0.0)], False, deadline(FakeClock()))
    assert caught.value.indexes == (1,)
    none = FakeResponse(404, {"error": {"code": 2009, "message": "Route could not be found"}})
    with pytest.raises(RouteNotFound):
        ors(Session(none)).route([(47.6, -122.33), (47.3, -119.8)], False, deadline(FakeClock()))


@pytest.mark.parametrize(
    ("outcome", "error"),
    [
        (FakeResponse(429, {}, {"Retry-After": "30"}), UpstreamLimited),
        (FakeResponse(403, {}), UpstreamError),
        (FakeResponse(503, {}), UpstreamError),
    ],
)
def test_quota_a_bad_key_and_an_outage_are_upstream_errors(outcome, error):
    with pytest.raises(error):
        ors(Session(outcome)).route([(47.6, -122.33), (47.3, -119.8)], False, deadline(FakeClock()))


# --- the safety net ---------------------------------------------------------------------------------


def osrm_for(handler):
    return OsrmRouter(_Transport(handler), "live")


class _Transport:
    def __init__(self, handler):
        self.handler = handler
        self.calls = 0

    def fetch(self, path, params, deadline):
        self.calls += 1
        return self.handler(path, params)


A = (47.6, -122.33)
B = (47.3, -119.8)


def hgv(session, osrm_body_):
    clock = FakeClock()
    osrm = osrm_for(lambda path, params: osrm_body_)
    return HgvRouter(ors(session, clock), osrm, clock), osrm, clock


def test_when_ors_answers_its_routes_are_used():
    router, osrm, _ = hgv(Session(FakeResponse(200, answer(feature()))), osrm_body(timed_route(line(A, B))))
    assert router.route([A, B], False, deadline()).engine == "ors" and osrm._transport.calls == 0


@pytest.mark.parametrize(
    "outcome",
    [
        FakeResponse(429, {}),
        FakeResponse(401, {}),
        FakeResponse(500, {}),
        FakeResponse(404, {"error": {"code": 2009, "message": "none"}}),
        FakeResponse(404, {"error": {"code": 2010, "message": "coordinate 0"}}),
        FakeResponse(200, {"features": "garbage"}),
        UpstreamTimeout("routing"),
    ],
)
def test_when_ors_cannot_answer_osrm_does_within_the_same_call(outcome):
    import requests

    outcome = requests.ReadTimeout("slow") if isinstance(outcome, UpstreamTimeout) else outcome
    router, osrm, _ = hgv(Session(outcome), osrm_body(timed_route(line(A, B))))
    response = router.route([A, B], False, deadline())
    assert response.engine == "osrm" and osrm._transport.calls == 1


def test_after_a_failure_ors_is_left_alone_for_two_minutes():
    session = Session(FakeResponse(429, {}), FakeResponse(200, answer(feature())))
    router, osrm, clock = hgv(session, osrm_body(timed_route(line(A, B))))
    assert router.route([A, B], False, deadline(clock)).engine == "osrm"
    assert router.route([A, B], False, deadline(clock)).engine == "osrm" and len(session.calls) == 1
    clock.sleep(121.0)
    assert router.route([A, B], False, deadline(clock)).engine == "ors" and len(session.calls) == 2


def test_a_trip_is_drawn_by_one_engine_and_says_which():
    """The primary came from ORS, so the detours go to ORS too (and never to OSRM)."""
    primary = feature(line(ORIGIN_C, DEST_C))
    router, osrm, _ = hgv(Session(FakeResponse(200, answer(primary))), osrm_body(timed_route(BASE)))
    seen = []
    ors_router = router.for_engine("ors")
    original = ors_router.route

    def spy(points, alternatives, deadline_):
        seen.append(len(points))
        if len(points) == 3:
            raise UpstreamError("routing")  # every detour fails: they are skipped, never rerouted to OSRM
        return original(points, alternatives, deadline_)

    ors_router.route = spy
    found = find_routes(trip(), ORIGIN, DEST, router, deadline())
    assert found.engine == "ors" and len(found.routes) == 1
    assert seen[0] == 2 and set(seen[1:]) == {3} and osrm._transport.calls == 0


ORIGIN_C, DEST_C = (ORIGIN.lat, ORIGIN.lon), (DEST.lat, DEST.lon)


def test_detours_of_ors_go_out_in_parallel():
    from planner.services.alternatives import _detour_batches

    router, _, _ = hgv(Session(FakeResponse(200, answer(feature()))), osrm_body(timed_route(BASE)))
    assert _detour_batches(router.for_engine("ors")) == 3
    assert _detour_batches(router.for_engine("osrm")) == 1  # the public server: one request a second


def test_a_fallback_route_set_is_remembered_for_two_minutes_only(monkeypatch):
    from types import SimpleNamespace

    ttls = []
    monkeypatch.setattr(wtr_cache, "cache_set", lambda key, value, ttl: ttls.append(ttl))
    body = osrm_body(timed_route(BASE), timed_route(NORTH), timed_route(SOUTH))

    class Fallback(FakeRouter):
        preferred_engine = "ors"  # wanted ORS, got OSRM

    clients = SimpleNamespace(mode="live", router=Fallback(lambda *_: body))
    cached_routes(trip(), ORIGIN, DEST, clients, deadline())
    assert ttls == [wtr_cache.TTL_ROUTES_FALLBACK_S] and wtr_cache.TTL_ROUTES_FALLBACK_S == 120
    clients = SimpleNamespace(mode="live", router=FakeRouter(lambda *_: body))
    ttls.clear()
    cached_routes(trip(), ORIGIN, DEST, clients, deadline())
    assert ttls == [wtr_cache.TTL_ROUTES_S]


def test_the_routes_cache_keeps_the_osrm_key_it_always_had_and_gives_ors_its_own():
    points = [(1.0, 2.0), (3.0, 4.0)]
    assert wtr_cache.routes_key("live", points) == wtr_cache.routes_key("live", points, "osrm")
    assert wtr_cache.routes_key("live", points, "ors") != wtr_cache.routes_key("live", points)


# --- wiring ---------------------------------------------------------------------------------------------


def test_without_a_key_the_router_is_osrm_and_with_one_it_is_the_net(settings, monkeypatch):
    from planner.clients import factory

    monkeypatch.setattr(factory, "_live", {})
    settings.WTR_ORS_API_KEY = ""
    assert isinstance(factory.build_clients("live").router, OsrmRouter)
    monkeypatch.setattr(factory, "_live", {})
    settings.WTR_ORS_API_KEY = KEY
    router = factory.build_clients("live").router
    assert isinstance(router, HgvRouter) and router.preferred_engine == "ors"
    monkeypatch.setattr(factory, "_live", {})


def test_fixture_mode_never_builds_ors(settings):
    from planner.clients import factory

    settings.WTR_ORS_API_KEY = KEY
    settings.WTR_FIXED_NOW = "2026-12-10T15:00:00Z"
    assert isinstance(factory.build_clients("fixture").router, OsrmRouter)


def test_a_plan_says_which_engine_drew_it(client, world):
    world.router = FakeRouter(lambda points, alternatives, n: osrm_body(timed_route(BASE)))
    plan = client.get("/api/plan", _query()).json()
    assert plan["meta"]["routing_engine"] == "osrm" and plan["meta"]["sources"]["routing"].startswith("OSRM")

    class Ors(FakeRouter):
        def route(self, points, alternatives, deadline_):
            return replace(super().route(points, alternatives, deadline_), engine="ors")

    world.router = Ors(
        lambda points, alternatives, n: (
            osrm_body(timed_route(BASE)) if len(points) == 2 else via_route(points)
        )
    )
    from django.core.cache import caches

    caches["default"].clear()
    plan = client.get("/api/plan", _query()).json()
    assert plan["meta"]["routing_engine"] == "ors"
    assert plan["meta"]["sources"]["routing"].startswith("OpenRouteService (heavy goods vehicle profile")


def _query():
    return {
        "origin": "Denver, CO",
        "destination": "Salt Lake City, UT",
        "departure": "2026-12-10T16:00",
        "tz": "America/Denver",
        "weight_lb": "35000",
    }


def test_parse_osrm_still_defaults_to_the_osrm_engine():
    assert parse_osrm(osrm_body(timed_route(BASE))).engine == "osrm"


def test_the_page_credits_openrouteservice_only_when_it_is_in_use(client, world, settings):
    plain = client.get("/api/config").json()["attribution"]
    assert "openrouteservice" not in plain
    settings.WTR_ORS_API_KEY = KEY
    credited = client.get("/api/config").json()["attribution"]
    assert credited.startswith(plain) and credited.endswith("openrouteservice.org by HeiGIT")


def test_an_osrm_of_your_own_may_take_detours_together_the_public_one_may_not():
    from planner.clients.osrm import HttpOsrmTransport

    clock = FakeClock()
    own = HttpOsrmTransport("agent", clock, base_url="http://localhost:5000", min_interval_s=0.0)
    public = HttpOsrmTransport("agent", clock)
    assert OsrmRouter(own, "live").detour_parallelism == 3
    assert OsrmRouter(public, "live").detour_parallelism == 1 and public.min_interval_s == 1.0
