"""Fixes found by checking the live product against reality: signed crossings, honest limits, hostile data."""

from __future__ import annotations

import math

import pytest
import requests

from planner.clients.base import MAX_BODY_BYTES, HttpHelper, RetryPolicy
from planner.clients.open_meteo import _number
from planner.domain.crossings import FT, clamp_around, known_crossing, with_known_crossing
from planner.domain.elevation import ElevationProfile
from planner.domain.models import HighPoint
from planner.domain.state_boxes import states_crossed
from planner.errors import UpstreamError, UpstreamLimited

from .contract import check_plan
from .fakes import FakeClock, FakeElevation, FakePassNames, FakeResponse, FakeSession, calm_series, deadline
from .test_api import get
from .test_plan_realism import mountain, storm_on_the_mountain


def high(lat, lon, feet, mile=10.0, relief_ft=3000.0):
    return HighPoint(
        mile=mile, elevation_m=feet * FT, relief_m=relief_ft * FT, other_side_m=1000 * FT, lat=lat, lon=lon
    )


# --- signed crossings -----


def test_the_ground_over_the_eisenhower_tunnel_becomes_the_road_in_it():
    found, crossing = with_known_crossing(high(39.67933, -105.91872, 12205))
    assert crossing is not None and crossing.tunnel
    assert found.name == "Eisenhower Tunnel (I-70)"
    assert found.elevation_m == pytest.approx(11158 * FT)
    assert found.relief_m == pytest.approx((3000 - 1047) * FT)


def test_a_pass_takes_its_signed_height_and_name():
    found, _ = with_known_crossing(high(47.4246, -121.4311, 3030))
    assert (found.name, round(found.elevation_m / FT)) == ("Snoqualmie Pass", 3022)


def test_the_nearest_crossing_wins_and_a_different_road_is_not_borrowed():
    # Loveland Pass itself (US-6) is 2.5 miles from the tunnel: it keeps its own name and height.
    found, _ = with_known_crossing(high(39.6640, -105.8785, 11990))
    assert found.name == "Loveland Pass"


def test_a_height_that_disagrees_is_not_a_match():
    assert known_crossing(high(47.4283, -121.4170, 5000)) is None  # the model says 5,000 ft at Snoqualmie
    assert known_crossing(high(40.0, -100.0, 3000)) is None  # no crossing near


def test_a_tunnel_caps_the_profile_around_it_and_nothing_else():
    profile = ElevationProfile((50.0, 55.0, 58.0, 61.0, 70.0), (3000.0, 3720.0, 3720.0, 3700.0, 3000.0), 5.0)
    capped = clamp_around(profile, 58.0, 3401.0)
    assert capped.meters == (3000.0, 3401.0, 3401.0, 3401.0, 3000.0)


# --- the plan says when it could not look at the road -----


def test_a_failed_elevation_lookup_is_said_in_the_plan(client, world):
    world.elevation = FakeElevation(mountain, error=UpstreamError("elevation"))
    world.passes = FakePassNames("Test Pass")
    storm_on_the_mountain(world)
    body = get(client).json()
    check_plan(body)
    assert body["meta"]["elevation"] == "unavailable"
    assert [w["code"] for w in body["warnings"]].count("elevation_unavailable") == 1


def test_a_good_lookup_says_ok_and_no_provider_says_nothing(client, world):
    assert get(client).json()["meta"]["elevation"] == "off"
    assert "elevation_unavailable" not in [w["code"] for w in get(client).json()["warnings"]]


def test_a_good_elevation_lookup_is_ok(client, world):
    world.elevation = FakeElevation(mountain)
    world.passes = FakePassNames("Test Pass")
    body = get(client).json()
    assert body["meta"]["elevation"] == "ok"
    assert all(w["code"] != "elevation_unavailable" for w in body["warnings"])


# --- numbers that are not numbers -----


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf"), True, "3", None])
def test_a_reading_that_is_not_a_finite_number_is_a_missing_value(value):
    assert _number(value) is None
    assert _number(3) == 3.0 and not math.isnan(_number(0.5))


# --- the busy upstream and the huge answer -----


def helper(session, clock):
    return HttpHelper(
        service="weather",
        base_url="https://example.test",
        user_agent="test",
        timeouts=(1.0, 1.0),
        policy=RetryPolicy(retries=1, backoff_s=(0.1,)),
        clock=clock,
        session=session,
    )


def test_a_429_that_does_not_clear_is_a_busy_service_not_a_broken_one():
    clock = FakeClock()
    with pytest.raises(UpstreamLimited) as info:
        helper(FakeSession(FakeResponse(429)), clock).get_json("/x", None, deadline(clock))
    assert info.value.code == "upstream_limited" and "about a minute" in info.value.message


class Streamed:
    """A response that hands out its body in pieces, as `requests` does with `stream=True`."""

    status_code = 200

    def __init__(self, size, headers=None):
        self.headers = headers or {}
        self._size = size
        self.closed = False
        self.read = 0

    def iter_content(self, chunk_size=65536):
        left = self._size
        yield b'{"pad":"'
        while left > 0:
            piece = min(chunk_size, left)
            self.read += piece
            left -= piece
            yield b"x" * piece
        yield b'"}'

    def close(self):
        self.closed = True


def test_an_answer_over_the_cap_is_refused_before_it_is_all_read():
    clock = FakeClock()
    big = Streamed(MAX_BODY_BYTES * 3)
    with pytest.raises(UpstreamError):
        helper(FakeSession(big), clock).get_json("/x", None, deadline(clock))
    assert big.closed and big.read < MAX_BODY_BYTES * 1.2


def test_a_declared_size_over_the_cap_is_refused_without_reading():
    clock = FakeClock()
    big = Streamed(10, {"Content-Length": str(MAX_BODY_BYTES + 1)})
    with pytest.raises(UpstreamError):
        helper(FakeSession(big), clock).get_json("/x", None, deadline(clock))
    assert big.read == 0


def test_a_normal_streamed_answer_is_parsed():
    clock = FakeClock()
    status, body = helper(FakeSession(Streamed(1000)), clock).get_json("/x", None, deadline(clock))
    assert status == 200 and len(body["pad"]) == 1000


def test_a_read_that_times_out_midway_is_an_upstream_error():
    class Broken(Streamed):
        def iter_content(self, chunk_size=65536):
            raise requests.ReadTimeout("slow")
            yield b""

    clock = FakeClock()
    with pytest.raises(UpstreamError):
        helper(FakeSession(Broken(1)), clock).get_json("/x", None, deadline(clock))


# --- Alaska and Hawaii are covered by the NWS -----


def test_alaska_and_hawaii_are_states_for_the_alert_query():
    assert states_crossed([(61.2, -149.9), (64.84, -147.7)]) == ("AK",)  # Anchorage to Fairbanks
    assert states_crossed([(21.3, -157.86)]) == ("HI",)


# --- advisories that never touch a level --------------------------------------------------------------------


def advisories_of(plan, code, route=0):
    return [a for a in plan["routes"][route]["advisories"] if a["code"] == code]


def test_snow_on_a_pass_is_an_advisory_around_the_pass_and_changes_no_level(client, world):
    world.elevation = FakeElevation(mountain)
    world.passes = FakePassNames("Test Pass")
    storm_on_the_mountain(world, snow_cm=0.2)  # a light snow only the crest sees
    body = get(client).json()
    check_plan(body)
    (advisory,) = advisories_of(body, "snow_on_pass")
    assert advisory["params"]["name"] == "Test Pass" and advisory["params"]["elevation_ft"] > 9000
    assert advisory["to_mi"] - advisory["from_mi"] <= 6.1  # the pass and a few miles, not 25
    crest = next(cp for cp in body["routes"][0]["checkpoints"] if cp["high_point"])
    assert "snow_on_pass" in crest["advisories"]


def test_visibility_under_a_mile_is_an_advisory_and_the_level_stays_as_the_rules_say(client, world):
    now_ts = int(world.clock.now().timestamp())
    world.weather.factory = lambda spot: calm_series(now_ts, visibility=700.0, code=45)
    body = get(client).json()
    (advisory,) = advisories_of(body, "low_visibility")
    assert advisory["params"] == {"visibility_mi": 0.4}
    assert {cp["level"] for cp in body["routes"][0]["checkpoints"]} == {"low"}
    world.weather.factory = lambda spot: calm_series(now_ts, visibility=1700.0)
    assert advisories_of(get(client, weight_lb="35001").json(), "low_visibility") == []


def test_a_us_highway_stretch_is_reported_with_its_road_and_miles(client, world):
    from .conftest import DENVER, SLC
    from .fakes import line, osrm_body, timed_route

    def step(ref, miles):
        return {"name": "", "ref": ref, "distance": miles * 1609.344, "mode": "driving"}

    steps = [step("I 25", 60), step("US 287", 45), step("I 80", 350)]
    base = line(DENVER, SLC)
    world.router.handler = lambda points, alternatives, n: osrm_body(timed_route(base, 30_000, steps=steps))
    body = get(client).json()
    check_plan(body)
    (side,) = advisories_of(body, "non_interstate")
    assert side["params"]["road"] == "US 287" and 30 <= side["params"]["miles"] <= 50
    assert "US 287" in body["routes"][0]["name"]


# --- every route over the same pass ------------------------------------------------------------------------


def test_routes_that_all_cross_the_same_named_pass_say_so():
    from planner.services.plan import _shared_pass

    def route(*passes):
        return {"high_points": [{"name": n, "elevation_ft": e} for n, e in passes]}

    both = [route(("Snoqualmie Pass", 3022), ("Ryegrass", 2000)), route(("Snoqualmie Pass", 3022))]
    warning = _shared_pass(both)
    assert warning["code"] == "all_routes_cross_pass"
    assert warning["params"] == {"name": "Snoqualmie Pass", "elevation_ft": 3022}
    assert _shared_pass([route(("Snoqualmie Pass", 3022)), route(("Stevens Pass", 4061))]) is None
    assert _shared_pass([route(("Snoqualmie Pass", 3022))]) is None  # one route is not an alternative
    assert _shared_pass([route((None, 3000)), route((None, 3000))]) is None  # unnamed: nothing to say


# --- the alerts are asked for while the forecast is; a very long trip says it looked for no passes ---------


def test_the_nws_is_asked_while_the_forecast_is_fetched_not_after(client, world):
    import threading

    from planner.clients.nws import NwsProvider

    from .fakes import FakeNwsTransport

    nws_started = threading.Event()
    overlapped = []

    class Watching(FakeNwsTransport):
        def alerts(self, areas, deadline):
            nws_started.set()
            return super().alerts(areas, deadline)

    transport = Watching()
    world.nws = NwsProvider(transport, "live", world.clock)
    original = world.weather.spot_series

    def spot_series(spots, deadline):
        overlapped.append(nws_started.wait(timeout=3))  # waits for the alerts call: only possible in parallel
        return original(spots, deadline)

    world.weather.spot_series = spot_series
    assert get(client).status_code == 200
    assert overlapped and all(overlapped)  # one forecast request per route, none of them ahead of the alerts


def test_a_trip_too_long_for_a_pass_search_says_profile_only(client, world):
    from planner.services.plan import _elevation_meta

    class Profile:
        def __init__(self, step_mi):
            self.profile = type("P", (), {"step_mi": step_mi})()

    assert _elevation_meta("ok", [Profile(5.0)]) == "ok"
    assert _elevation_meta("ok", [Profile(9.0)]) == "profile_only"
    assert _elevation_meta("unavailable", [None]) == "unavailable"
    assert _elevation_meta("off", [None]) == "off"


def test_demo_and_fixture_alerts_are_not_called_national_weather_service_alerts():
    from planner.services.plan import _alerts_source

    class Clients:
        mode = "fixture"

    assert "made up" in _alerts_source(Clients(), True) and "recorded" in _alerts_source(Clients(), True)
    Clients.mode = "live"
    assert _alerts_source(Clients(), True) == "Demo alerts (made up)"
    assert _alerts_source(Clients(), False).startswith("National Weather Service")
