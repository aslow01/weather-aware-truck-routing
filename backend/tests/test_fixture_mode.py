"""Fixture mode with the recorded trips.

The golden files `tests/data/plan.json`, `heatmap.json` and `config.json` are the FX-04 plan, the FX-09
heatmap and the fixture config. A change to them needs a commit that says why; regenerate with
`WTR_REGEN_GOLDEN=1 pytest`.
"""

from __future__ import annotations

import json
import os
from datetime import UTC, datetime
from pathlib import Path

import pytest

from planner.management.commands.record_fixtures import record

from .contract import check_heatmap, check_plan, check_stops
from .fakes import FakeClock, FakeResponse, FakeSession

DATA = Path(__file__).parent / "data"
DEPARTURE = "2026-12-10T09:00"  # the next full hour after the frozen clock (15:00Z = 08:00 Denver)
T1 = {"origin": "Denver, CO", "destination": "Salt Lake City, UT", "tz": "America/Denver"}
T2 = {"origin": "Chicago, IL", "destination": "Minneapolis, MN", "tz": "America/Chicago"}


@pytest.fixture(autouse=True)
def fixture_mode(settings):
    settings.WTR_MODE = "fixture"
    settings.WTR_FIXED_NOW = "2026-12-10T15:00:00Z"


def plan(client, trip=T1, weight=35000, interval=25, departure=DEPARTURE, path="plan"):
    query = {**trip, "departure": departure, "weight_lb": weight}
    if path == "plan":
        query["interval_mi"] = interval
    response = client.get(f"/api/{path}", query)
    assert response.status_code == 200, response.content[:300]
    return response.json()


def route_a(body):
    return body["routes"][0]


def miles(route, level):
    return route["summary"]["miles_by_level"][level]


# --- FX-01 .. FX-08 --------------------------------------------------------------------------------------


def test_fx_meta_and_mode(client):
    body = plan(client)
    assert body["meta"]["mode"] == "fixture"
    assert body["meta"]["weather_source"] == "synthetic"
    assert body["meta"]["generated_at"] == "2026-12-10T15:00:00Z"
    check_plan(body)


def test_fx04_two_or_more_routes_and_some_risk(client):
    body = plan(client)
    assert len(body["routes"]) >= 2
    assert any(cp["level"] != "low" for r in body["routes"] for cp in r["checkpoints"])


def test_fx02_vs_fx03_the_wind_stretch_flips_at_30001_lb(client):
    low, high = plan(client, weight=30000), plan(client, weight=30001)
    assert miles(route_a(low), "no_travel") == 0.0
    assert miles(route_a(high), "no_travel") > 0.0
    assert miles(route_a(low), "severe") > miles(route_a(high), "severe")
    for a, b in zip(route_a(low)["checkpoints"], route_a(high)["checkpoints"], strict=True):
        assert (a["lat"], a["lon"], a["eta_utc"], a["weather"]) == (
            b["lat"],
            b["lon"],
            b["eta_utc"],
            b["weather"],
        )
    flipped = [
        b
        for a, b in zip(route_a(low)["checkpoints"], route_a(high)["checkpoints"], strict=True)
        if a["level"] != b["level"]
    ]
    assert flipped and all(cp["load_rule"] == "no_travel_wind_45_54_over_30000_lb" for cp in flipped)


def test_fx01_vs_fx04_no_travel_miles_differ_with_the_load(client):
    light, heavy = plan(client, weight=25000), plan(client, weight=35000)
    assert all(miles(r, "no_travel") == 0.0 for r in light["routes"])
    assert miles(route_a(heavy), "no_travel") > 0.0
    assert all(cp["load_rule"] == "none" for r in light["routes"] for cp in r["checkpoints"])


def test_fx01_the_wind_route_has_severe_miles_from_wind_with_no_load_rule(client):
    body = plan(client, weight=25000)
    assert miles(route_a(body), "severe") > 0.0
    assert any(
        cp["levels"]["wind"] == "severe" and cp["load_rule"] == "none" for cp in route_a(body)["checkpoints"]
    )


def test_fx05_the_40000_lb_rule(client):
    body = plan(client, weight=45000)
    rules = {cp["load_rule"] for r in body["routes"] for cp in r["checkpoints"]}
    assert "severe_wind_35_44_over_40000_lb" in rules


def test_fx04_all_five_levels_and_a_recommendation_without_no_travel(client):
    body = plan(client)
    levels = {cp["level"] for r in body["routes"] for cp in r["checkpoints"]}
    assert levels == {"low", "moderate", "high", "severe", "no_travel"}
    recommended = next(r for r in body["routes"] if r["recommended"])
    assert miles(recommended, "no_travel") == 0.0
    assert body["recommendation"]["avoids_no_travel"] is True


def test_fx_p7_the_recommendation_changes_between_25000_and_35000_lb(client):
    assert (
        plan(client, weight=25000)["recommendation"]["route_id"]
        != plan(client, weight=35000)["recommendation"]["route_id"]
    )


@pytest.mark.parametrize("interval", [10, 25, 50])
def test_fx06_checkpoint_counts_follow_the_interval(client, interval):
    for route in plan(client, interval=interval)["routes"]:
        length = route["distance_mi"]
        expected = sum(1 for k in range(10_000) if k * interval < length - 0.5) + 1
        assert route["summary"]["checkpoint_count"] == expected
        assert sum(cp["represented_mi"] for cp in route["checkpoints"]) == pytest.approx(
            length, abs=0.1 * expected
        )


def test_fx07_a_departure_into_the_storm_has_no_travel_wind_at_any_load(client):
    for weight in (25000, 35000):
        body = plan(client, weight=weight, departure="2026-12-10T11:00")
        stormy = [cp for cp in route_a(body)["checkpoints"] if cp["weather"]["wind_mph"] >= 55]
        assert stormy and all(cp["level"] == "no_travel" for cp in stormy)
        assert any(
            "(55 mph or more) → No Travel for any load." in reason
            for cp in stormy
            for reason in cp["reasons"]
        )


def test_fx08_chicago_to_minneapolis_is_all_low(client):
    body = plan(client, T2, departure="2026-12-10T10:00")
    assert all(cp["level"] == "low" for r in body["routes"] for cp in r["checkpoints"])
    assert all(r["summary"]["avg_risk"] == 0.0 for r in body["routes"])
    assert body["recommendation"]["reason_code"] in ("shortest_time", "only_route")
    assert body["recommendation"]["route_id"] == "A"


# --- FX-09 .. FX-12 ---------------------------------------------------------------------------------------


def frame_worst(heat):
    count = heat["count"]
    return [max(heat["risk"][p * 49 + h] for p in range(count)) for h in range(49)]


def test_fx09_heatmap_frames(client):
    heat = plan(client, path="heatmap")
    check_heatmap(heat)
    worst = frame_worst(heat)
    assert len(set(worst)) > 1
    assert all(w == 0 for w in worst[20:])
    assert max(worst) == 4


def test_fx10_the_corridor_reaches_no_travel_though_the_25000_lb_plan_has_none(client):
    assert all(miles(r, "no_travel") == 0.0 for r in plan(client, weight=25000)["routes"])
    assert max(frame_worst(plan(client, weight=25000, path="heatmap"))) == 4


def test_fx11_lattice_is_within_the_node_cap(client):
    heat = plan(client, path="heatmap")
    assert 1 <= heat["count"] <= 200
    assert heat["cell"]["spacing_mi"] > 8


def test_fx12_an_unrecorded_place_is_fixture_missing(client):
    response = client.get(
        "/api/plan", {**T1, "origin": "Atlantis, ZZ", "departure": DEPARTURE, "weight_lb": 35000}
    )
    assert response.status_code == 503
    error = response.json()["error"]
    assert error["code"] == "fixture_missing"
    assert error["message"] == (
        "Demo mode only has recorded trips: "
        "Denver, CO → Salt Lake City, UT and Chicago, IL → Minneapolis, MN."
    )


def test_a_recorded_place_pair_in_another_combination_is_fixture_missing(client):
    response = client.get(
        "/api/plan", {**T1, "destination": "Minneapolis, MN", "departure": DEPARTURE, "weight_lb": 35000}
    )
    assert response.status_code == 503


def test_coordinates_in_fixture_mode_have_no_recorded_route(client):
    response = client.get(
        "/api/plan", {**T1, "origin": "39.7, -105.0", "departure": DEPARTURE, "weight_lb": 35000}
    )
    assert response.status_code == 503


def test_config_is_frozen(client):
    config = client.get("/api/config").json()
    assert config["mode"] == "fixture"
    assert config["now_utc"] == "2026-12-10T15:00:00Z"
    assert config["departure_window_utc"] == {"min": "2026-12-10T14:00:00Z", "max": "2026-12-15T15:00:00Z"}
    assert len(config["examples"]) == 2


def test_every_example_combination_is_recorded(client):
    for trip, departure in ((T1, DEPARTURE), (T2, "2026-12-10T10:00")):
        for weight in (25000, 30000, 30001, 35000, 45000):
            for interval in (10, 25, 50):
                plan(client, trip, weight, interval, departure)
        for weight in (25000, 35000):
            plan(client, trip, weight, departure=departure, path="heatmap")


def test_the_demo_scenario_is_a_noop_in_fixture_mode(client):
    response = client.get("/api/plan", {**T1, "departure": DEPARTURE, "weight_lb": 35000, "scenario": "demo"})
    assert response.status_code == 200
    assert response.json()["meta"]["mode"] == "fixture"


def test_the_same_request_twice_is_byte_identical_apart_from_timings(client):
    from django.core.cache import caches

    first = plan(client)
    caches["default"].clear()
    second = plan(client)
    first["meta"].pop("timings_ms")
    second["meta"].pop("timings_ms")
    assert first == second


def test_no_network_is_touched(client):
    plan(client)  # the autouse socket guard raises on any connect


# --- golden files and samples ----------------------------


def _golden(name: str, payload: dict) -> None:
    payload = json.loads(json.dumps(payload))
    if "meta" in payload and "timings_ms" in payload["meta"]:
        payload["meta"]["timings_ms"] = {}
    path = DATA / name
    if os.environ.get("WTR_REGEN_GOLDEN") == "1":
        path.write_text(json.dumps(payload, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    assert json.loads(path.read_text(encoding="utf-8")) == payload, f"{name} drifted; regenerate and say why"


def test_fx04_plan_matches_the_golden_file(client):
    _golden("plan.json", plan(client))


def test_fx09_heatmap_matches_the_golden_file(client):
    _golden("heatmap.json", plan(client, path="heatmap"))


def test_golden_config_matches(client):
    _golden("config.json", client.get("/api/config").json())


# --- the recorder round trip ----------------------------


def test_record_then_serve_from_the_files(tmp_path, settings, client):
    from planner.clients.base import Deadline, FrozenClock
    from planner.clients.fixtures import FixtureGeocodeTransport, FixtureOsrmTransport
    from planner.clients.nominatim import normalize_key
    from planner.clients.osrm import build_request

    from .fakes import osrm_body, timed_route

    now = datetime(2026, 12, 10, 15, 0, tzinfo=UTC)
    places = {"Denver, CO": (39.7392, -104.9903), "Salt Lake City, UT": (40.7608, -111.8910)}
    coords = {
        "Denver, CO": (39.7392, -104.9903),
        "Salt Lake City, UT": (40.7608, -111.8910),
        "Chicago, IL": (41.8781, -87.6298),
        "Minneapolis, MN": (44.9778, -93.2650),
    }

    def nominatim(url, params):
        lat, lon = coords[params["q"]]
        return FakeResponse(
            200, [{"lat": str(lat), "lon": str(lon), "display_name": params["q"], "extra": "dropped"}]
        )

    from .fakes import line

    def osrm(url, params):
        points = [tuple(map(float, p.split(",")))[::-1] for p in url.rsplit("/", 1)[1].split(";")]
        path = []
        for a, b in zip(points, points[1:], strict=False):
            path += line(a, b)[(1 if path else 0) :]
        return FakeResponse(200, osrm_body(timed_route(path)))

    del places
    out = tmp_path / "fx"
    overpass = FakeSession(
        FakeResponse(
            200,
            {
                "elements": [
                    {"type": "node", "id": 7, "lat": 39.8, "lon": -105.0, "tags": {"amenity": "truck_stop"}}
                ]
            },
        )
    )
    clock = FakeClock(now)
    lines = record(
        out, now, "test-agent", FakeSession(handler=nominatim), FakeSession(handler=osrm), clock, overpass
    )
    assert len(lines) == 2
    assert len(list((out / "geocode").glob("*.json"))) == 4
    assert list((out / "osrm").glob("*.json.gz"))
    # One search around each distinct Hours-of-Service stop, recorded and 2 s apart.
    assert overpass.calls and all(c["url"].endswith("/api/interpreter") for c in overpass.calls)
    assert len(list((out / "overpass").glob("*.json.gz"))) == len(overpass.calls)
    assert all(c["headers"]["User-Agent"] == "test-agent" for c in overpass.calls)
    assert sum(1 for wait in clock.sleeps if wait == 2.0) == len(overpass.calls)

    # The fixture clients return byte-identical data for the same keys.
    deadline = Deadline(FrozenClock(now), 50)
    key = normalize_key("Denver, CO", "us,ca")
    recorded = FixtureGeocodeTransport(out).search(key, "Denver, CO", "us,ca", deadline)
    assert recorded == {"lat": "39.7392", "lon": "-104.9903", "display_name": "Denver, CO"}
    path, params = build_request([coords["Denver, CO"], coords["Salt Lake City, UT"]], True)
    body = FixtureOsrmTransport(out).fetch(path, params, deadline)
    assert body["code"] == "Ok" and body["routes"]

    # An unrecorded request is a 503, never a network call.
    from planner.errors import FixtureMissing

    with pytest.raises(FixtureMissing):
        FixtureOsrmTransport(out).fetch("/route/v1/driving/0.00000,0.00000;1.00000,1.00000", params, deadline)


def test_record_only_stops_replays_the_trips_and_records_the_searches(tmp_path, settings):
    """The real fixtures stay untouched: only Overpass is called (a fake here), once per distinct stop."""
    import shutil

    root = settings.WTR_FIXTURES_DIR
    out = tmp_path / "fx"
    for folder in ("geocode", "osrm"):
        shutil.copytree(root / folder, out / folder)
    before = {p.name: p.read_bytes() for p in (out / "osrm").iterdir()}
    now = datetime(2026, 12, 10, 15, 0, tzinfo=UTC)
    overpass = FakeSession(FakeResponse(200, {"elements": []}))
    lines = record(out, now, "test-agent", overpass_session=overpass, clock=FakeClock(now), only_stops=True)
    assert len(lines) == 2 and overpass.calls
    assert len(list((out / "overpass").glob("*.json.gz"))) == len(overpass.calls)
    assert {p.name: p.read_bytes() for p in (out / "osrm").iterdir()} == before


# --- stops around the Hours-of-Service stops ---------------------------------------------------------


def hos_stops(client):
    return [
        (trip["origin"], route["id"], stop)
        for trip in (T1, T2)
        for route in plan(client, trip)["routes"]
        for stop in route["stops"]
    ]


def test_every_hos_stop_of_the_example_trips_has_recorded_places(client):
    stops = hos_stops(client)
    assert len(stops) >= 4
    for origin, route_id, stop in stops:
        response = client.get("/api/stops", {"lat": stop["lat"], "lon": stop["lon"]})
        assert response.status_code == 200, (origin, route_id, response.content[:200])
        body = response.json()
        check_stops(body)
        assert body["meta"]["mode"] == "fixture" and body["stops"], (origin, route_id, stop)


def test_stops_are_deterministic_and_filterable_in_fixture_mode(client):
    _, _, stop = hos_stops(client)[0]
    query = {"lat": stop["lat"], "lon": stop["lon"]}
    first = client.get("/api/stops", query).json()
    again = client.get("/api/stops", query).json()
    assert first["stops"] == again["stops"]
    rest = client.get("/api/stops", {**query, "need": "rest"}).json()
    assert all(s["kind"] != "fuel" for s in rest["stops"])
    assert rest["total"] <= first["total"]


def test_a_place_that_was_not_recorded_is_fixture_missing(client):
    response = client.get("/api/stops", {"lat": "35.0", "lon": "-100.0"})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "fixture_missing"


def test_hos_stops_carry_their_position_on_the_route(client):
    for _, _, stop in hos_stops(client):
        assert 36 < stop["lat"] < 46 and -113 < stop["lon"] < -86
