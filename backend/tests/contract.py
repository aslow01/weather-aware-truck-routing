"""Every key and type of the API contract, checked by one function per payload."""

from __future__ import annotations

import re
from typing import Any

ISO_SECONDS = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
ISO_MINUTES = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$")
LEVELS = {"low", "moderate", "high", "severe", "no_travel"}


def decimals(value: float) -> int:
    text = repr(value)
    return len(text.split(".")[1]) if "." in text and "e" not in text else 0


def expect_keys(obj: dict[str, Any], keys: set[str], where: str) -> None:
    assert set(obj) == keys, f"{where}: keys {sorted(obj)} != {sorted(keys)}"


def is_number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


def check_place(place: dict[str, Any]) -> None:
    expect_keys(place, {"query", "label", "lat", "lon"}, "place")
    assert isinstance(place["query"], str) and isinstance(place["label"], str)
    assert decimals(place["lat"]) <= 5 and decimals(place["lon"]) <= 5


def check_checkpoint(cp: dict[str, Any]) -> None:
    expect_keys(
        cp,
        {
            "index",
            "lat",
            "lon",
            "mile",
            "represented_mi",
            "eta_utc",
            "weather",
            "levels",
            "load_rule",
            "level",
            "score",
            "reasons",
            "reasons_data",
            "decider",
        },
        "checkpoint",
    )
    assert isinstance(cp["index"], int)
    assert decimals(cp["lat"]) <= 5 and decimals(cp["lon"]) <= 5
    assert decimals(cp["mile"]) <= 1 and decimals(cp["represented_mi"]) <= 2
    assert ISO_MINUTES.match(cp["eta_utc"])
    weather = cp["weather"]
    expect_keys(
        weather,
        {"forecast_time_utc", "wind_mph", "gust_mph", "rain_in_hr", "snow_in_hr", "filled"},
        "weather",
    )
    assert ISO_MINUTES.match(weather["forecast_time_utc"])
    assert isinstance(weather["wind_mph"], int)
    assert weather["gust_mph"] is None or isinstance(weather["gust_mph"], int)
    assert is_number(weather["rain_in_hr"]) and is_number(weather["snow_in_hr"])
    assert isinstance(weather["filled"], bool)
    expect_keys(cp["levels"], {"wind_table", "wind", "rain", "snow"}, "levels")
    assert set(cp["levels"].values()) <= LEVELS
    assert cp["load_rule"] in {
        "none",
        "severe_wind_35_44_over_40000_lb",
        "no_travel_wind_45_54_over_30000_lb",
    }
    assert cp["level"] in LEVELS
    assert cp["score"] in (0, 1, 2, 3, 4)
    assert cp["reasons"] and all(isinstance(r, str) for r in cp["reasons"])
    check_reasons_data(cp)
    check_decider(cp)


REASON_CODES = {
    "all_clear",
    "wind_band",
    "wind_load_rule",
    "wind_no_travel_any_load",
    "precip_band",
    "precip_no_travel",
}


def check_reasons_data(cp: dict[str, Any]) -> None:
    data = cp["reasons_data"]
    assert len(data) == len(cp["reasons"])
    for item in data:
        expect_keys(item, {"code", "params"}, "reason data")
        assert item["code"] in REASON_CODES and isinstance(item["params"], dict)
        assert all(is_number(v) or isinstance(v, str) for v in item["params"].values())


def check_decider(cp: dict[str, Any]) -> None:
    decider = cp["decider"]
    if cp["score"] == 0:
        assert decider is None
        return
    expect_keys(
        decider,
        {"variable", "value", "unit", "level", "threshold", "strict", "band", "load_rule", "load"},
        "decider",
    )
    assert decider["variable"] in ("wind", "rain", "snow")
    assert decider["unit"] == ("mph" if decider["variable"] == "wind" else "in/hr")
    assert decider["level"] == cp["level"]
    assert is_number(decider["value"]) and is_number(decider["threshold"])
    assert isinstance(decider["strict"], bool)
    expect_keys(decider["band"], {"level", "min", "max"}, "band")
    assert decider["band"]["level"] in LEVELS and decider["band"]["min"] == decider["threshold"]
    assert decider["load_rule"] == cp["load_rule"]
    if cp["load_rule"] == "none":
        assert decider["load"] is None
    else:
        expect_keys(decider["load"], {"weight_lb", "over_lb"}, "load")


def check_breakdown(route: dict[str, Any]) -> None:
    breakdown = route["score_breakdown"]
    expect_keys(breakdown, {"levels", "points_total", "distance_mi", "avg_risk"}, "score_breakdown")
    assert [row["level"] for row in breakdown["levels"]] == ["low", "moderate", "high", "severe", "no_travel"]
    for weight, row in enumerate(breakdown["levels"]):
        expect_keys(row, {"level", "weight", "miles", "points"}, "breakdown row")
        assert row["weight"] == weight
        assert row["miles"] == route["summary"]["miles_by_level"][row["level"]]
        assert abs(row["points"] - row["miles"] * weight) < 0.051
    assert abs(sum(r["points"] for r in breakdown["levels"]) - breakdown["points_total"]) < 0.051
    assert breakdown["distance_mi"] == route["distance_mi"]
    assert breakdown["avg_risk"] == route["summary"]["avg_risk"]
    assert abs(breakdown["points_total"] / breakdown["distance_mi"] - breakdown["avg_risk"]) <= 0.011


def check_route(route: dict[str, Any]) -> None:
    expect_keys(
        route,
        {
            "id",
            "name",
            "source",
            "distance_mi",
            "driving_s",
            "duration_s",
            "osrm_duration_s",
            "departure_utc",
            "arrival_utc",
            "stops",
            "geometry",
            "rank",
            "recommended",
            "summary",
            "score_breakdown",
            "checkpoints",
        },
        "route",
    )
    assert route["id"] in ("A", "B", "C")
    assert route["source"] in ("osrm_primary", "osrm_alternative", "via_waypoint")
    assert decimals(route["distance_mi"]) <= 1
    for key in ("driving_s", "duration_s", "osrm_duration_s", "rank"):
        assert isinstance(route[key], int), key
    assert route["duration_s"] >= route["driving_s"]
    assert ISO_SECONDS.match(route["departure_utc"]) and ISO_SECONDS.match(route["arrival_utc"])
    for stop in route["stops"]:
        expect_keys(stop, {"kind", "mile", "start_utc", "duration_s", "lat", "lon"}, "stop")
        assert stop["kind"] in ("break_30min", "rest_10h")
        assert decimals(stop["lat"]) <= 5 and decimals(stop["lon"]) <= 5
        assert ISO_MINUTES.match(stop["start_utc"])
    assert isinstance(route["geometry"], str) and route["geometry"]
    assert isinstance(route["recommended"], bool)
    summary = route["summary"]
    expect_keys(summary, {"miles_by_level", "avg_risk", "max_level", "checkpoint_count"}, "summary")
    expect_keys(summary["miles_by_level"], LEVELS, "miles_by_level")
    assert all(decimals(v) <= 1 for v in summary["miles_by_level"].values())
    assert decimals(summary["avg_risk"]) <= 2
    assert summary["max_level"] in LEVELS
    assert summary["checkpoint_count"] == len(route["checkpoints"])
    check_breakdown(route)
    miles = [cp["mile"] for cp in route["checkpoints"]]
    assert miles == sorted(miles)
    for cp in route["checkpoints"]:
        check_checkpoint(cp)


def check_plan(plan: dict[str, Any]) -> None:
    expect_keys(plan, {"request", "routes", "recommendation", "warnings", "heatmap_query", "meta"}, "plan")
    request = plan["request"]
    expect_keys(
        request,
        {
            "origin",
            "destination",
            "departure_local",
            "tz",
            "departure_utc",
            "weight_lb",
            "interval_mi",
            "scenario",
        },
        "request",
    )
    check_place(request["origin"])
    check_place(request["destination"])
    assert re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$", request["departure_local"])
    assert ISO_SECONDS.match(request["departure_utc"])
    assert request["scenario"] in ("live", "demo")
    routes = plan["routes"]
    assert 1 <= len(routes) <= 3
    assert [r["id"] for r in routes] == sorted(r["id"] for r in routes)
    for route in routes:
        check_route(route)
    recommendation = plan["recommendation"]
    expect_keys(
        recommendation,
        {"route_id", "reason_code", "reason", "reason_data", "avoids_no_travel", "ranking"},
        "recommendation",
    )
    data = recommendation["reason_data"]
    expect_keys(data, {"code", "params"}, "reason_data")
    assert data["code"] == recommendation["reason_code"]
    expect_keys(
        data["params"],
        {
            "winner",
            "metric",
            "unit",
            "equal_on",
            "winner_value",
            "others",
            "avoids_no_travel",
            "slower_min",
            "tie_routes",
        },
        "reason_data params",
    )
    assert data["params"]["winner"] == recommendation["route_id"]
    assert sum(r["recommended"] for r in routes) == 1
    assert [r["id"] for r in routes if r["recommended"]] == [recommendation["route_id"]]
    assert sorted(recommendation["ranking"]) == sorted(r["id"] for r in routes)
    assert isinstance(recommendation["avoids_no_travel"], bool)
    for warning in plan["warnings"]:
        expect_keys(warning, {"code", "message", "params"}, "warning")
        assert isinstance(warning["params"], dict)
        assert warning["code"] in {
            "fewer_than_three_routes",
            "no_safe_route",
            "severe_on_recommended",
            "weather_gap_filled",
        }
    assert plan["heatmap_query"].startswith("origin=")
    meta = plan["meta"]
    expect_keys(meta, {"mode", "weather_source", "generated_at", "sources", "timings_ms"}, "meta")
    assert meta["mode"] in ("live", "fixture") and meta["weather_source"] in ("open-meteo", "synthetic")
    assert ISO_SECONDS.match(meta["generated_at"])
    expect_keys(meta["sources"], {"routing", "geocoding", "weather"}, "sources")
    assert all(isinstance(v, int) for v in meta["timings_ms"].values())


def check_heatmap(heat: dict[str, Any]) -> None:
    expect_keys(
        heat,
        {
            "start_utc",
            "hours",
            "step_s",
            "tz",
            "weight_lb",
            "cell",
            "count",
            "lat",
            "lon",
            "risk",
            "wind_mph",
            "rain_in_hr_x1000",
            "snow_in_hr_x1000",
            "meta",
        },
        "heatmap",
    )
    assert ISO_SECONDS.match(heat["start_utc"])
    assert heat["hours"] == 49 and heat["step_s"] == 3600
    expect_keys(heat["cell"], {"dlat", "dlon", "spacing_mi", "half_width_mi"}, "cell")
    count = heat["count"]
    assert 1 <= count <= 200
    assert len(heat["lat"]) == len(heat["lon"]) == count
    assert all(decimals(v) <= 4 for v in heat["lat"] + heat["lon"])
    for key in ("risk", "wind_mph", "rain_in_hr_x1000", "snow_in_hr_x1000"):
        values = heat[key]
        assert len(values) == count * 49, key
        assert all(isinstance(v, int) for v in values), key
    assert all(-1 <= v <= 4 for v in heat["risk"])
    expect_keys(heat["meta"], {"mode", "weather_source", "generated_at", "timings_ms"}, "heatmap meta")


STOP_KINDS = ("truck_stop", "service_area", "rest_area", "fuel", "parking")


def check_stops(body: dict[str, Any]) -> None:
    expect_keys(body, {"request", "stops", "total", "meta"}, "stops")
    expect_keys(body["request"], {"lat", "lon", "radius_mi", "limit", "need"}, "stops request")
    assert body["request"]["need"] in ("any", "rest", "fuel")
    assert isinstance(body["total"], int) and body["total"] >= len(body["stops"])
    assert len(body["stops"]) <= body["request"]["limit"]
    previous = -1.0
    for stop in body["stops"]:
        expect_keys(
            stop,
            {
                "id",
                "kind",
                "name",
                "brand",
                "lat",
                "lon",
                "distance_mi",
                "hgv",
                "hgv_diesel",
                "hgv_spaces",
                "toilets",
                "shower",
                "open_24_7",
                "osm_url",
            },
            "stop place",
        )
        assert re.match(r"^(node|way|relation)/[1-9]\d*$", stop["id"])
        assert stop["kind"] in STOP_KINDS
        assert stop["name"] is None or isinstance(stop["name"], str)
        assert stop["brand"] is None or isinstance(stop["brand"], str)
        assert decimals(stop["lat"]) <= 5 and decimals(stop["lon"]) <= 5
        assert decimals(stop["distance_mi"]) <= 1
        assert body["request"]["radius_mi"] >= stop["distance_mi"] >= previous
        previous = stop["distance_mi"]
        assert stop["hgv"] in ("yes", "designated", "no", "unknown")
        for key in ("hgv_diesel", "toilets", "shower", "open_24_7"):
            assert stop[key] is None or isinstance(stop[key], bool)
        assert stop["hgv_spaces"] is None or isinstance(stop["hgv_spaces"], int)
        assert stop["osm_url"] == f"https://www.openstreetmap.org/{stop['id']}"
    meta = body["meta"]
    expect_keys(meta, {"mode", "source", "attribution", "generated_at", "timings_ms"}, "stops meta")
    assert meta["source"] == "openstreetmap" and ISO_SECONDS.match(meta["generated_at"])
