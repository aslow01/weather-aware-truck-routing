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
    from planner.domain.models import HighPoint
    from planner.domain.sampling import checkpoint_positions, merge_high_points

    for route in plan(client, interval=interval)["routes"]:
        length = route["distance_mi"]
        regular = sum(1 for k in range(10_000) if k * interval < length - 0.5) + 1
        assert len(checkpoint_positions(length, interval)) == regular
        # The passes and summits of the route take a checkpoint of their own (and push out close ones).
        crests = [HighPoint(h["mile"], 0.0, 0.0) for h in route["high_points"]]
        expected = len(merge_high_points(checkpoint_positions(length, interval), crests, interval)[0])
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


# --- the road itself: passes, elevation, freshness ------------------------------------------------------


def high_points(body):
    return [(r["id"], h) for r in body["routes"] for h in r["high_points"]]


def test_the_example_trip_over_the_rockies_has_its_passes_with_signed_names_and_heights(client):
    found = {(rid, h["name"]): h for rid, h in high_points(plan(client))}
    # The table of well-known crossings gives the height on the sign, not the ground model's.
    assert found[("B", "Vail Pass")]["elevation_ft"] == 10662
    assert found[("B", "Soldier Summit")]["elevation_ft"] == 7477
    assert found[("A", "Parleys Summit")]["elevation_ft"] == 7120
    assert all(h["relief_ft"] >= 1000 for _, h in high_points(plan(client)))


def test_the_eisenhower_tunnel_is_not_called_loveland_pass_and_is_not_twelve_thousand_feet(client):
    """The ground over the tunnel is 12,205 ft; the road is at 11,158 ft and is a different road from US-6."""
    body = plan(client)
    names = {h["name"]: h for _, h in high_points(body)}
    assert "Loveland Pass" not in names
    tunnel = names["Eisenhower Tunnel (I-70)"]
    assert tunnel["elevation_ft"] == 11158
    route = next(r for r in body["routes"] if tunnel in r["high_points"])
    assert max(route["elevation_profile"]["ft"]) <= 11158 + 1  # the mountain over the bore is not road


def test_every_high_point_is_a_checkpoint_of_its_own_and_reads_the_forecast_at_its_elevation(client):
    for route in plan(client)["routes"]:
        checkpoints = route["checkpoints"]
        for h in route["high_points"]:
            cp = checkpoints[h["checkpoint_index"]]
            assert (cp["mile"], cp["lat"], cp["lon"]) == (h["mile"], h["lat"], h["lon"])
            assert cp["high_point"] == {k: h[k] for k in ("name", "elevation_ft", "relief_ft")}
            assert cp["elevation_ft"] == h["elevation_ft"]
        assert [cp["index"] for cp in checkpoints] == list(range(len(checkpoints)))


def test_the_synthetic_weather_is_colder_on_the_pass_than_in_the_valley(client):
    route = plan(client)["routes"][1]
    pass_temp = [cp["weather"]["temp_f"] for cp in route["checkpoints"] if cp["high_point"]]
    valley = route["checkpoints"][0]["weather"]["temp_f"]
    assert len(pass_temp) >= 2 and max(pass_temp[:2]) < valley  # the two passes in the snow storm


def test_the_synthetic_weather_agrees_with_itself(client):
    """Rain is never below freezing, a freezing level is never above warm air, heavy snow cuts the view."""
    for trip in (T1, T2):
        for route in plan(client, trip=trip)["routes"]:
            for cp in route["checkpoints"]:
                w = cp["weather"]
                if w["condition"] in ("rain", "rain_light", "rain_heavy", "drizzle"):
                    # The slot takes the colder of two hours, so the hour of the change can read a degree or
                    # two under the rain; never the 20 to 28 F of a "heavy rain" label.
                    assert w["temp_f"] >= 30, (cp["mile"], w)
                if w["condition"] in ("snow", "snow_light", "snow_heavy"):
                    assert w["temp_f"] <= 32, (cp["mile"], w)
                if w["condition"] == "snow_heavy":
                    assert w["visibility_mi"] is not None and w["visibility_mi"] <= 1.0, (cp["mile"], w)
                if w["temp_f"] is not None and w["temp_f"] <= 20 and cp["elevation_ft"] is not None:
                    assert w["freezing_level_ft"] < cp["elevation_ft"] + 200, (cp["mile"], w)


def test_the_fixture_plan_has_every_new_field_and_a_fixed_clock_for_the_forecast_age(client):
    body = plan(client)
    check_plan(body)
    meta = body["meta"]
    assert meta["weather_run_utc"] == "2026-12-10T14:00:00Z" and meta["weather_model"] == "Demo"
    assert meta["hrrr_until_utc"] is None  # made-up storms have no model run to end
    assert meta["fetched_at"] == "2026-12-10T15:00:00Z"
    assert meta["departure_lead_h"] == 1 and meta["far_departure"] is False
    assert [s["code"] for s in body["routes"][1]["states"]] == ["CO", "UT"]
    assert body["conditions_now"]["origin"]["temp_f"] is not None


def test_the_chicago_trip_is_flat_and_has_no_high_points(client):
    body = plan(client, T2)
    assert high_points(body) == []
    assert all(r["elevation_profile"] is not None for r in body["routes"])
    assert [s["code"] for s in body["routes"][0]["states"]] == ["IL", "WI", "MN"]


def test_advisories_never_move_a_level_in_the_fixture_trip(client):
    body = plan(client)
    assert any(r["advisories"] for r in body["routes"])
    for route in body["routes"]:
        for cp in route["checkpoints"]:
            assert cp["level"] == ["low", "moderate", "high", "severe", "no_travel"][cp["score"]]


def test_a_trip_with_other_intervals_asks_for_no_elevation_that_was_not_recorded(client):
    for interval in (10, 50):
        plan(client, interval=interval)  # a missing fixture would make the profile null
        assert all(r["elevation_profile"] for r in plan(client, interval=interval)["routes"])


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


def elevation_answers(url, params):
    """Open-Meteo's elevation endpoint for the recorder tests: a 3,000 m mountain at longitude -108."""
    import math

    lons = [float(x) for x in params["longitude"].split(",")]
    heights = [1500.0 + 1500.0 * math.exp(-(((lon + 108.0) / 0.5) ** 2)) for lon in lons]
    return FakeResponse(200, {"elevation": [round(h) for h in heights]})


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
    elevation = FakeSession(handler=elevation_answers)
    lines = record(
        out,
        now,
        "test-agent",
        FakeSession(handler=nominatim),
        FakeSession(handler=osrm),
        clock,
        overpass,
        elevation,
        nws_session=FakeSession(FakeResponse(200, {"features": []})),
    )
    assert len(lines) == 2
    assert "high points: (no name)" in lines[0] and lines[1].endswith("high points: none")
    # The elevation of the roads was asked for politely: named agent, 100 points a call, 11 s apart.
    assert elevation.calls and all(c["headers"]["User-Agent"] == "test-agent" for c in elevation.calls)
    assert all(len(c["params"]["latitude"].split(",")) <= 100 for c in elevation.calls)
    assert sum(1 for wait in clock.sleeps if wait == 11.0) >= len(elevation.calls) - 2
    assert len(list((out / "elevation").glob("*.json.gz"))) == len(elevation.calls)
    assert len(list((out / "geocode").glob("*.json"))) == 4
    assert list((out / "osrm").glob("*.json.gz"))
    # One search around each distinct Hours-of-Service stop, recorded and 2 s apart.
    assert overpass.calls and all(c["url"].endswith("/api/interpreter") for c in overpass.calls)
    assert len(list((out / "overpass").glob("*.json.gz"))) == len(overpass.calls)
    assert all(c["headers"]["User-Agent"] == "test-agent" for c in overpass.calls)
    searches = [c for c in overpass.calls if "mountain_pass" not in c["params"]["data"]]
    assert len(searches) < len(overpass.calls)  # and one search for the names of the passes
    assert sum(1 for wait in clock.sleeps if wait == 2.0) >= len(searches)  # one before each stop search

    # The fixture clients return byte-identical data for the same keys.
    deadline = Deadline(FrozenClock(now), 50)
    key = normalize_key("Denver, CO", "us,ca")
    recorded = FixtureGeocodeTransport(out).search(key, "Denver, CO", "us,ca", deadline)
    assert recorded == {
        "lat": "39.7392",
        "lon": "-104.9903",
        "display_name": "Denver, CO",
        "label": "Denver, CO",
        "country": None,  # the fake answer has no address details
        "candidates": [],
    }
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
    elevation = FakeSession(handler=elevation_answers)
    lines = record(
        out,
        now,
        "test-agent",
        overpass_session=overpass,
        elevation_session=elevation,
        clock=FakeClock(now),
        only_stops=True,
    )
    assert len(lines) == 2 and overpass.calls and elevation.calls
    assert len(list((out / "overpass").glob("*.json.gz"))) == len(overpass.calls)
    assert {p.name: p.read_bytes() for p in (out / "osrm").iterdir()} == before


def test_record_only_terrain_keeps_everything_and_records_elevations_and_pass_names(tmp_path, settings):
    import shutil

    root = settings.WTR_FIXTURES_DIR
    out = tmp_path / "fx"
    for folder in ("geocode", "osrm", "overpass"):
        shutil.copytree(root / folder, out / folder)
    before = {p.name: p.read_bytes() for folder in ("geocode", "osrm") for p in (out / folder).iterdir()}
    stops_before = {p.name for p in (out / "overpass").iterdir() if p.name != "x"}
    now = datetime(2026, 12, 10, 15, 0, tzinfo=UTC)
    overpass = FakeSession(
        FakeResponse(
            200,
            {
                "elements": [
                    {
                        "type": "node",
                        "id": 9,
                        "lat": 41.65,
                        "lon": -108.0,
                        "tags": {"mountain_pass": "yes", "name": "Test Pass"},
                    }
                ]
            },
        )
    )
    elevation = FakeSession(handler=elevation_answers)
    lines = record(
        out,
        now,
        "test-agent",
        overpass_session=overpass,
        elevation_session=elevation,
        clock=FakeClock(now),
        only_terrain=True,
    )
    assert len(lines) == 2 and elevation.calls
    assert all("mountain_pass" in c["params"]["data"] for c in overpass.calls)  # only name searches, no stops
    assert len(overpass.calls) == 1  # one search, for the high points of the trip that has them
    assert {
        p.name: p.read_bytes() for folder in ("geocode", "osrm") for p in (out / folder).iterdir()
    } == before
    assert stops_before <= {p.name for p in (out / "overpass").iterdir()}
    assert len(list((out / "overpass").glob("*.json.gz"))) == len(stops_before) + 1
    assert "Test Pass" in lines[0]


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


# --- National Weather Service alerts ------------------------------------------------------------------


def test_record_only_nws_records_alerts_and_zones_and_touches_nothing_else(tmp_path, settings):
    import gzip
    import shutil

    from .test_nws_domain import box, feature

    root = settings.WTR_FIXTURES_DIR
    out = tmp_path / "fx"
    for folder in ("geocode", "osrm", "overpass", "elevation"):
        shutil.copytree(root / folder, out / folder)
    before = {p.name: p.read_bytes() for p in (out / "osrm").iterdir()}
    now = datetime(2026, 12, 10, 15, 0, tzinfo=UTC)
    alert = feature(zones=("WYZ106",), start=int(now.timestamp()), end=int(now.timestamp()) + 36000)

    def nws(url, params):
        if url.endswith("/alerts/active"):
            return FakeResponse(200, {"features": [alert]})
        body = {"properties": {"id": "WYZ106", "name": "x"}, "geometry": box(40, 41, -106, -105)}
        return FakeResponse(200, body)

    session = FakeSession(handler=nws)
    record(out, now, "test-agent", clock=FakeClock(now), only_nws=True, nws_session=session)
    urls = [c["url"] for c in session.calls]
    assert any(u.endswith("/alerts/active") for u in urls)
    assert any(u.endswith("/zones/forecast/WYZ106") for u in urls)
    assert all(c["headers"]["User-Agent"] == settings.WTR_NWS_USER_AGENT for c in session.calls)
    files = sorted(p.name for p in (out / "nws").iterdir())
    assert "zone-WYZ106.json.gz" in files and any(f.startswith("alerts-") for f in files)
    zone = json.loads(gzip.open(out / "nws" / "zone-WYZ106.json.gz").read())
    assert set(zone) == {"id", "geometry"}  # only the border is kept
    assert {p.name: p.read_bytes() for p in (out / "osrm").iterdir()} == before
    assert not (out / "overpass").exists() or len(list((out / "overpass").iterdir())) == len(
        list((root / "overpass").iterdir())
    )


def test_fixture_mode_replays_alerts_as_if_recorded_at_the_frozen_now(client):
    body = plan(client)
    assert body["meta"]["nws"]["status"] == "ok"
    assert body["meta"]["nws"]["fetched_at"] == "2026-12-10T15:00:00Z"
    alerts = route_a(body)["nws_alerts"]
    assert alerts, "the recorded High Wind Warning on I-80 in Wyoming is under route A"
    assert alerts[0]["event"] == "High Wind Warning" and alerts[0]["category"] == "wind"
    assert 0 < alerts[0]["from_mi"] < alerts[0]["to_mi"] < route_a(body)["distance_mi"]
    assert alerts[0]["tz"] == "America/Denver"
    assert body["meta"]["nws"]["alert_count"] >= 1


def test_the_alerts_are_advisory_the_levels_do_not_change(client, monkeypatch):
    with_alerts = plan(client)
    monkeypatch.setattr("planner.clients.factory.FixtureNwsTransport.alerts", lambda *a: {"features": []})
    from django.core.cache import cache

    cache.clear()
    without = plan(client)
    assert without["routes"][0]["nws_alerts"] == []
    for a, b in zip(with_alerts["routes"], without["routes"], strict=True):
        assert [cp["level"] for cp in a["checkpoints"]] == [cp["level"] for cp in b["checkpoints"]]
        assert a["summary"] == b["summary"] and a["rank"] == b["rank"]
    assert with_alerts["recommendation"] == without["recommendation"]


def test_a_trip_without_recorded_alerts_has_none_and_still_plans(client):
    body = plan(client, T2)
    assert body["meta"]["nws"]["status"] == "ok"
    assert all(r["nws_alerts"] == [] for r in body["routes"])
