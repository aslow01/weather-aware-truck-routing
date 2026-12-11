"""The route additions through the API: zones without asking, alerts, road names, places and warnings."""

from __future__ import annotations

from dataclasses import replace

from planner.clients.base import Spot
from planner.clients.nws import NwsProvider
from planner.clients.open_meteo import cell_of, spot_center
from planner.errors import UpstreamError

from .conftest import DENVER, SLC
from .contract import check_heatmap, check_plan
from .fakes import (
    FakeNwsTransport,
    FakeWeather,
    calm_series,
    line,
    osrm_body,
    timed_route,
)
from .test_api import get
from .test_nws_domain import box, feature, iso

NOW_TS = 1_796_914_800  # 2026-12-10T15:00:00Z


def zoned_weather(world, zone_of):
    """Weather whose series name a zone per 0.05 degree cell: `zone_of(cell)` -> IANA name or None."""

    def series(where):
        # A plan asks per forecast spot (0.01 degree), the origin's zone per cell: both map to a cell.
        cell = cell_of(*spot_center(where)) if isinstance(where, Spot) else where
        return replace(calm_series(NOW_TS), tz=zone_of(cell))

    world.weather = FakeWeather(series)


def without_zone(query: dict) -> dict:
    return {**query, "tz": None}


# --- time zones ---------------------------------------------------------------------------------------


def test_without_a_zone_the_departure_is_read_on_the_origin_clock(client, world):
    zoned_weather(world, lambda cell: "America/Denver")
    plan = get(client, tz=None).json()
    check_plan(plan)
    request = plan["request"]
    assert request["tz"] == "America/Denver" and request["tz_source"] == "origin"
    assert request["departure_local"] == "2026-12-10T16:00"
    assert request["departure_utc"] == "2026-12-10T23:00:00Z"
    route = plan["routes"][0]
    assert {cp["tz"] for cp in route["checkpoints"]} == {"America/Denver"}
    assert route["arrival_tz"] == "America/Denver"
    assert "tz=America%2FDenver" in plan["heatmap_query"]


def test_an_explicit_zone_still_places_the_departure_and_is_reported_as_asked(client, world):
    zoned_weather(world, lambda cell: "America/Denver")
    plan = get(client, tz="America/New_York", departure="2026-12-10T18:00").json()
    assert plan["request"]["tz"] == "America/New_York" and plan["request"]["tz_source"] == "request"
    assert plan["request"]["departure_utc"] == "2026-12-10T23:00:00Z"
    # The checkpoints are in the zone of their own place, whatever zone the departure was typed in.
    assert {cp["tz"] for cp in plan["routes"][0]["checkpoints"]} == {"America/Denver"}


def test_each_checkpoint_has_the_zone_of_its_own_place_and_arrival_follows_the_destination(client, world):
    from planner.clients.open_meteo import cell_of

    split = cell_of(40.3, -108.0)[1]
    zoned_weather(world, lambda cell: "America/Denver" if cell[1] > split else "America/Phoenix")
    plan = get(client).json()
    zones = [cp["tz"] for cp in plan["routes"][0]["checkpoints"]]
    assert zones[0] == "America/Denver" and zones[-1] == "America/Phoenix"
    assert plan["routes"][0]["arrival_tz"] == "America/Phoenix"
    assert plan["request"]["tz_source"] == "request"


def test_without_zone_data_the_estimate_stands_in_and_says_so(client, world):
    plan = get(client, tz=None).json()  # the fake series carry no zone
    assert plan["request"]["tz"] == "America/Denver" and plan["request"]["tz_source"] == "estimated"
    assert {cp["tz"] for cp in plan["routes"][0]["checkpoints"]} == {"America/Denver"}


def test_a_plan_asked_on_a_stand_in_clock_answers_the_same_trip_on_the_origin_clock_from_the_cache(
    client, world
):
    zoned_weather(world, lambda cell: "America/Denver")
    first = get(
        client, tz="UTC", departure="2026-12-10T23:00"
    ).json()  # "leave now": an instant written in UTC
    assert first["request"]["tz"] == "UTC"
    again = get(
        client, tz=None, departure="2026-12-10T16:00"
    ).json()  # the same instant on the origin's wall clock
    assert set(again["meta"]["timings_ms"]) == {"total"}  # no second build
    assert again["routes"] == first["routes"]
    request = again["request"]
    assert request["tz"] == "America/Denver" and request["tz_source"] == "origin"
    assert (
        request["departure_local"] == "2026-12-10T16:00"
        and request["departure_utc"] == "2026-12-10T23:00:00Z"
    )
    assert (
        "tz=America%2FDenver" in again["heatmap_query"]
        and "departure=2026-12-10T16%3A00" in again["heatmap_query"]
    )
    # The first answer keeps saying what was asked.
    assert get(client, tz="UTC", departure="2026-12-10T23:00").json()["request"]["tz"] == "UTC"


def test_the_origin_clock_alias_is_not_made_for_another_instant(client, world):
    zoned_weather(world, lambda cell: "America/Denver")
    get(client, tz="UTC", departure="2026-12-10T23:00")
    other = get(client, tz=None, departure="2026-12-10T17:00").json()
    assert "routing" in other["meta"]["timings_ms"]  # 17:00 Denver is another hour: a real build


def test_a_departure_in_the_past_on_the_origin_clock_is_a_field_error(client, world):
    zoned_weather(world, lambda cell: "America/Denver")
    response = get(client, tz=None, departure="2026-12-10T05:00")
    assert response.status_code == 400
    error = response.json()["error"]
    assert (
        list(error["fields"]) == ["departure"]
        and error["fields_data"]["departure"]["code"] == "departure_in_past"
    )


def test_the_heatmap_also_works_without_a_zone(client, world):
    zoned_weather(world, lambda cell: "America/Denver")
    heat = get(client, "/api/heatmap", tz=None, departure="2026-12-10T16:00").json()
    check_heatmap(heat)
    assert heat["tz"] == "America/Denver" and heat["start_utc"] == "2026-12-10T23:00:00Z"


def test_a_failing_weather_service_fails_the_zoneless_plan_like_any_other(client, world):
    world.weather = FakeWeather(lambda cell: (_ for _ in ()).throw(UpstreamError("weather")))
    assert get(client, tz=None).status_code == 502


# --- NWS alerts ---------------------------------------------------------------------------------------


def with_nws(world, transport):
    world.nws = NwsProvider(transport, "live", world.clock)
    return transport


def test_an_alert_on_the_road_is_in_the_plan_with_its_miles_and_zone(client, world):
    warning = feature(
        zones=(), geometry=box(40.0, 41.5, -109.5, -108.0), start=NOW_TS, end=NOW_TS + 20 * 3600
    )
    with_nws(world, FakeNwsTransport({"features": [warning]}))
    zoned_weather(world, lambda cell: "America/Denver")
    plan = get(client).json()
    check_plan(plan)
    (alert,) = plan["routes"][0]["nws_alerts"]
    assert alert["event"] == "High Wind Warning" and alert["tz"] == "America/Denver"
    assert alert["ends_utc"] == iso(NOW_TS + 20 * 3600).replace("+00:00", "Z")
    assert plan["meta"]["nws"] == {"status": "ok", "fetched_at": "2026-12-10T15:00:00Z", "alert_count": 1}
    assert plan["meta"]["sources"]["alerts"].startswith("National Weather Service")


def test_alerts_never_change_levels_scores_or_the_recommendation(client, world):
    zoned_weather(world, lambda cell: "America/Denver")
    plain = get(client).json()
    warning = feature(
        zones=(), geometry=box(39.0, 42.0, -112.0, -104.0), start=NOW_TS, end=NOW_TS + 40 * 3600
    )
    from django.core.cache import cache

    cache.clear()
    with_nws(world, FakeNwsTransport({"features": [warning]}))
    flagged = get(client).json()
    assert flagged["routes"][0]["nws_alerts"] and not plain["routes"][0]["nws_alerts"]
    for a, b in zip(plain["routes"], flagged["routes"], strict=True):
        assert [(c["level"], c["score"]) for c in a["checkpoints"]] == [
            (c["level"], c["score"]) for c in b["checkpoints"]
        ]
        assert a["summary"] == b["summary"] and a["rank"] == b["rank"]
    assert plain["recommendation"] == flagged["recommendation"]


def test_the_nws_down_never_blocks_the_plan(client, world):
    with_nws(world, FakeNwsTransport(fail=UpstreamError("alerts")))
    response = get(client)
    assert response.status_code == 200
    plan = response.json()
    check_plan(plan)
    assert plan["meta"]["nws"] == {"status": "unavailable", "fetched_at": None, "alert_count": 0}
    assert all(r["nws_alerts"] == [] for r in plan["routes"])


def test_no_nws_configured_says_unavailable(client, world):
    assert get(client).json()["meta"]["nws"]["status"] == "unavailable"


# --- road names and the shared start ---------------------------------------------------------------


def test_routes_are_named_from_their_roads_and_the_second_says_where_it_splits(client, world):
    base = line(DENVER, SLC)
    cut = int(len(base) * 0.4)
    other = base[:cut] + [(lat + 0.8, lon) for lat, lon in base[cut:]]

    def steps(ref, miles=400):
        return [{"name": "", "ref": ref, "distance": miles * 1609.344, "mode": "driving"}]

    body = osrm_body(
        timed_route(base, 30_000, steps=steps("I 80")), timed_route(other, 31_000, steps=steps("US 40"))
    )
    world.router.handler = lambda points, alternatives, n: body if n == 0 else osrm_body(timed_route(base))
    plan = get(client).json()
    check_plan(plan)
    names = {r["id"]: r["name"] for r in plan["routes"]}
    assert names["A"] == "I-80" and names["B"] == "US 40"
    assert plan["routes"][0]["shared_start"] is None
    shared = plan["routes"][1]["shared_start"]
    assert (
        shared["route_id"] == "A"
        and 0.3 * plan["routes"][1]["distance_mi"] < shared["miles"] < 0.5 * plan["routes"][1]["distance_mi"]
    )


# --- places ----------------------------------------------------------------------------------------


def test_places_carry_their_country_and_candidates(client, world):
    def search(key, text, countries, deadline):
        found = world.geocoding.places.get(" ".join(text.casefold().split()))
        return {
            "lat": str(found[0]),
            "lon": str(found[1]),
            "display_name": f"{text}, Somewhere, United States",
            "label": text,
            "country": "US",
            "candidates": [{"query": "Denver, NC", "label": "Denver, NC", "lat": "35.5", "lon": "-81.0"}],
        }

    world.geocoding.search = search
    plan = get(client).json()
    check_plan(plan)
    origin = plan["request"]["origin"]
    assert origin["country"] == "US" and origin["candidates"][0]["query"] == "Denver, NC"
    assert origin["full_label"] == "Denver, CO, Somewhere, United States"
    assert not [w for w in plan["warnings"] if w["code"] == "outside_us"]


def test_a_place_outside_the_us_adds_a_warning(client, world):
    def search(key, text, countries, deadline):
        found = world.geocoding.places.get(" ".join(text.casefold().split()))
        country = "CA" if text.startswith("Denver") else "US"
        return {
            "lat": str(found[0]),
            "lon": str(found[1]),
            "display_name": text,
            "label": text,
            "country": country,
        }

    world.geocoding.search = search
    plan = get(client).json()
    check_plan(plan)
    (warning,) = [w for w in plan["warnings"] if w["code"] == "outside_us"]
    assert warning["params"] == {"places": ["origin"], "countries": ["CA"]}
    assert "Canadian weather alerts" in warning["message"]


def test_typed_coordinates_make_no_country_claim(client, world):
    plan = get(client, origin="39.7392, -104.9903").json()
    assert "country" not in plan["request"]["origin"]
    assert not [w for w in plan["warnings"] if w["code"] == "outside_us"]
