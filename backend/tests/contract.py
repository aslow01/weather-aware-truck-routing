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
    required = {"query", "label", "lat", "lon"}
    optional = {"full_label", "country", "candidates"}
    assert required <= set(place) <= required | optional, f"place: keys {sorted(place)}"
    assert isinstance(place["query"], str) and isinstance(place["label"], str)
    assert decimals(place["lat"]) <= 5 and decimals(place["lon"]) <= 5
    if "full_label" in place:
        assert isinstance(place["full_label"], str) and place["full_label"] != place["label"]
    if "country" in place:
        assert re.fullmatch(r"[A-Z]{2}", place["country"])
    if "candidates" in place:
        assert 1 <= len(place["candidates"]) <= 4
        for candidate in place["candidates"]:
            expect_keys(candidate, required, "place candidate")
            assert candidate["label"] != place["label"]
            assert decimals(candidate["lat"]) <= 5 and decimals(candidate["lon"]) <= 5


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
            "elevation_ft",
            "high_point",
            "lead_hours",
            "lead",
            "advisories",
            "tz",
        },
        "checkpoint",
    )
    assert isinstance(cp["index"], int)
    assert isinstance(cp["tz"], str) and "/" in cp["tz"]
    assert decimals(cp["lat"]) <= 5 and decimals(cp["lon"]) <= 5
    assert decimals(cp["mile"]) <= 1 and decimals(cp["represented_mi"]) <= 2
    assert ISO_MINUTES.match(cp["eta_utc"])
    weather = cp["weather"]
    expect_keys(
        weather,
        {
            "forecast_time_utc",
            "wind_mph",
            "gust_mph",
            "rain_in_hr",
            "snow_in_hr",
            "filled",
            "temp_f",
            "feels_like_f",
            "condition",
            "visibility_mi",
            "precip_probability",
            "freezing_level_ft",
            "is_day",
        },
        "weather",
    )
    check_weather_extras(weather)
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
    check_checkpoint_extras(cp)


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


CONDITIONS = {
    "clear",
    "partly_cloudy",
    "overcast",
    "fog",
    "freezing_fog",
    "drizzle",
    "freezing_drizzle",
    "rain_light",
    "rain",
    "rain_heavy",
    "freezing_rain",
    "snow_light",
    "snow",
    "snow_heavy",
    "thunderstorm",
}


def int_or_none(value: Any) -> bool:
    return value is None or (isinstance(value, int) and not isinstance(value, bool))


def check_weather_extras(weather: dict[str, Any]) -> None:
    for key in ("temp_f", "feels_like_f", "precip_probability", "freezing_level_ft"):
        assert int_or_none(weather[key]), key
    assert weather["condition"] is None or weather["condition"] in CONDITIONS
    visibility = weather["visibility_mi"]
    assert visibility is None or (
        is_number(visibility) and 0 <= visibility < 10 and decimals(visibility) <= 1
    )
    assert weather["is_day"] is None or isinstance(weather["is_day"], bool)
    probability = weather["precip_probability"]
    assert probability is None or 0 <= probability <= 100


def check_checkpoint_extras(cp: dict[str, Any]) -> None:
    assert int_or_none(cp["elevation_ft"])
    high = cp["high_point"]
    if high is not None:
        expect_keys(high, {"name", "elevation_ft", "relief_ft"}, "high_point")
        assert high["name"] is None or isinstance(high["name"], str)
        assert isinstance(high["elevation_ft"], int) and isinstance(high["relief_ft"], int)
    assert isinstance(cp["lead_hours"], int) and cp["lead_hours"] >= 0
    expected = "outlook" if cp["lead_hours"] > 72 else "trend" if cp["lead_hours"] >= 24 else "normal"
    assert cp["lead"] == expected
    assert set(cp["advisories"]) <= {"ice_possible", "high_gusts", "low_visibility", "snow_on_pass"}


def check_route_extras(route: dict[str, Any]) -> None:
    for state in route["states"]:
        expect_keys(state, {"code", "name", "from_mi", "to_mi", "road_info_url"}, "state")
        assert len(state["code"]) == 2 and state["from_mi"] <= state["to_mi"]
        assert state["road_info_url"].startswith("https://")
    assert isinstance(route["after_dark_min"], int) and route["after_dark_min"] >= 0
    for item in route["advisories"]:
        expect_keys(item, {"code", "from_mi", "to_mi", "eta_from_utc", "eta_to_utc", "params"}, "advisory")
        assert item["code"] in (
            "ice_possible",
            "high_gusts",
            "low_visibility",
            "snow_on_pass",
            "non_interstate",
        )
        assert 0 <= item["from_mi"] <= item["to_mi"] <= route["distance_mi"] + 0.1
        assert ISO_MINUTES.match(item["eta_from_utc"]) and ISO_MINUTES.match(item["eta_to_utc"])
        if item["code"] == "high_gusts":
            expect_keys(item["params"], {"gust_mph", "weight_lb", "light_load"}, "gust params")
        elif item["code"] == "low_visibility":
            expect_keys(item["params"], {"visibility_mi"}, "visibility params")
        elif item["code"] == "snow_on_pass":
            expect_keys(item["params"], {"name", "elevation_ft"}, "snow on pass params")
        elif item["code"] == "non_interstate":
            expect_keys(item["params"], {"road", "miles"}, "non-interstate params")
            assert re.match(r"^[A-Z]{2,3} \d{1,4}[A-Z]?$", item["params"]["road"])
        else:
            expect_keys(item["params"], {"temp_f"}, "ice params")
    profile = route["elevation_profile"]
    if profile is not None:
        expect_keys(profile, {"step_mi", "ft"}, "elevation_profile")
        assert profile["step_mi"] >= 5.0 and len(profile["ft"]) >= 2
        assert all(isinstance(v, int) for v in profile["ft"])
    for high in route["high_points"]:
        expect_keys(
            high,
            {"checkpoint_index", "mile", "lat", "lon", "name", "elevation_ft", "relief_ft"},
            "high point",
        )
        assert route["checkpoints"][high["checkpoint_index"]]["high_point"] is not None


def check_condition_now(item: dict[str, Any] | None) -> None:
    if item is None:
        return
    expect_keys(
        item,
        {
            "time_utc",
            "source",
            "station",
            "temp_f",
            "feels_like_f",
            "condition",
            "visibility_mi",
            "wind_mph",
            "gust_mph",
            "is_day",
        },
        "condition now",
    )
    assert item["source"] in ("observed", "forecast")
    assert (item["station"] is not None) == (item["source"] == "observed")
    assert ISO_MINUTES.match(item["time_utc"])
    assert item["condition"] is None or item["condition"] in CONDITIONS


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


def check_shared_start(route: dict[str, Any]) -> None:
    shared = route["shared_start"]
    if shared is None:
        return
    expect_keys(shared, {"route_id", "miles"}, "shared_start")
    assert shared["route_id"] in ("A", "B") and shared["route_id"] < route["id"]
    assert decimals(shared["miles"]) <= 1 and 10 <= shared["miles"] <= route["distance_mi"]


NWS_CATEGORIES = {"wind", "winter", "cold", "visibility", "flood", "storm"}


def check_nws_alert(alert: dict[str, Any], distance_mi: float) -> None:
    expect_keys(
        alert,
        {
            "id",
            "event",
            "category",
            "severity",
            "headline",
            "area",
            "sender",
            "from_mi",
            "to_mi",
            "eta_from_utc",
            "eta_to_utc",
            "starts_utc",
            "ends_utc",
            "tz",
            "url",
        },
        "nws alert",
    )
    assert alert["category"] in NWS_CATEGORIES
    assert alert["severity"] in ("Extreme", "Severe", "Moderate", "Minor", "Unknown")
    assert 0 <= alert["from_mi"] <= alert["to_mi"] <= distance_mi + 0.1
    assert decimals(alert["from_mi"]) <= 1 and decimals(alert["to_mi"]) <= 1
    assert ISO_SECONDS.match(alert["eta_from_utc"]) and ISO_SECONDS.match(alert["eta_to_utc"])
    for key in ("starts_utc", "ends_utc"):
        assert alert[key] is None or ISO_SECONDS.match(alert[key])
    assert alert["url"] is None or alert["url"].startswith("https://forecast.weather.gov/")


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
            "arrival_tz",
            "shared_start",
            "nws_alerts",
            "stops",
            "geometry",
            "rank",
            "recommended",
            "summary",
            "score_breakdown",
            "checkpoints",
            "states",
            "advisories",
            "after_dark_min",
            "elevation_profile",
            "high_points",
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
    assert route["arrival_tz"] == route["checkpoints"][-1]["tz"]
    check_shared_start(route)
    for alert in route["nws_alerts"]:
        check_nws_alert(alert, route["distance_mi"])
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
    check_route_extras(route)


def check_plan(plan: dict[str, Any]) -> None:
    expect_keys(
        plan,
        {"request", "routes", "conditions_now", "recommendation", "warnings", "heatmap_query", "meta"},
        "plan",
    )
    expect_keys(plan["conditions_now"], {"origin", "destination"}, "conditions_now")
    check_condition_now(plan["conditions_now"]["origin"])
    check_condition_now(plan["conditions_now"]["destination"])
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
            "tz_source",
        },
        "request",
    )
    check_place(request["origin"])
    check_place(request["destination"])
    assert re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$", request["departure_local"])
    assert ISO_SECONDS.match(request["departure_utc"])
    assert request["scenario"] in ("live", "demo")
    assert request["tz_source"] in ("request", "origin", "estimated")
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
            "outside_us",
            "elevation_unavailable",
            "all_routes_cross_pass",
        }
    assert plan["heatmap_query"].startswith("origin=")
    meta = plan["meta"]
    expect_keys(
        meta,
        {
            "mode",
            "weather_source",
            "routing_engine",
            "generated_at",
            "sources",
            "weather_run_utc",
            "weather_model",
            "fetched_at",
            "departure_lead_h",
            "far_departure",
            "timings_ms",
            "nws",
            "elevation",
            "hrrr_until_utc",
        },
        "meta",
    )
    assert meta["elevation"] in ("ok", "unavailable", "off", "profile_only")
    for key in ("weather_run_utc", "fetched_at", "hrrr_until_utc"):
        assert meta[key] is None or ISO_SECONDS.match(meta[key]), key
    assert meta["weather_model"] in (None, "HRRR", "Demo")
    assert isinstance(meta["departure_lead_h"], int) and isinstance(meta["far_departure"], bool)
    assert meta["far_departure"] == (meta["departure_lead_h"] > 48)
    expect_keys(meta["nws"], {"status", "fetched_at", "alert_count"}, "meta nws")
    assert meta["nws"]["status"] in ("ok", "partial", "unavailable", "not_covered")
    assert meta["nws"]["fetched_at"] is None or ISO_SECONDS.match(meta["nws"]["fetched_at"])
    assert isinstance(meta["nws"]["alert_count"], int)
    assert meta["mode"] in ("live", "fixture") and meta["weather_source"] in ("open-meteo", "synthetic")
    assert meta["routing_engine"] in ("osrm", "ors")
    assert ISO_SECONDS.match(meta["generated_at"])
    expect_keys(meta["sources"], {"routing", "geocoding", "weather", "alerts"}, "sources")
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
