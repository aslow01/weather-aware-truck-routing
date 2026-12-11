"""API contract tests via the Django test client with fake upstreams."""

from __future__ import annotations

import json
import logging

import pytest

from planner.clients.base import NoSegment
from planner.errors import RouteNotFound, UpstreamError, UpstreamTimeout

from .conftest import DENVER, SLC
from .contract import check_heatmap, check_plan
from .fakes import calm_series, line, osrm_body, timed_route

QUERY = {
    "origin": "Denver, CO",
    "destination": "Salt Lake City, UT",
    "departure": "2026-12-10T16:00",
    "tz": "America/Denver",
    "weight_lb": "35000",
}


def get(client, path="/api/plan", **overrides):
    query = {**QUERY, **overrides}
    return client.get(path, {k: v for k, v in query.items() if v is not None})


def error_of(response, status, code):
    assert response.status_code == status, response.content[:300]
    body = response.json()
    assert body["error"]["code"] == code
    return body["error"]


# --- health, config ----------------------------------------------------------------------------------


def test_health(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "mode": "live"}


def test_config_live(client, world):
    config = client.get("/api/config").json()
    assert config["now_utc"] == "2026-12-10T15:00:00Z"
    assert config["mode"] == "live"
    assert config["intervals_mi"] == [10, 25, 50] and config["default_interval_mi"] == 25
    assert config["departure_window_utc"] == {"min": "2026-12-10T14:00:00Z", "max": "2026-12-15T15:00:00Z"}
    assert config["weight_lb"] == {"min": 0, "max": 150000, "default": 35000}
    assert config["heatmap_max_hour"] == 48
    assert [e["scenario"] for e in config["examples"]] == ["live", "live", "demo"]
    assert config["attribution"] == (
        "Weather data by Open-Meteo.com (CC BY 4.0) · Alerts by the US National Weather Service · "
        "Routing by OSRM · Geocoding by Nominatim · Map data © OpenStreetMap contributors"
    )
    for example in config["examples"]:
        assert set(example) == {"label", "origin", "destination", "tz", "scenario"}


def test_fixture_config_omits_the_demo_storm(client, world):
    world.mode = "fixture"
    config = client.get("/api/config").json()
    assert config["mode"] == "fixture"
    assert [e["scenario"] for e in config["examples"]] == ["live", "live"]


# --- plan ------------------------------------------------------------------------------------------------


def test_plan_contract_and_echo(client, world):
    response = get(client)
    assert response.status_code == 200
    plan = response.json()
    check_plan(plan)
    assert plan["request"]["departure_utc"] == "2026-12-10T23:00:00Z"
    assert plan["request"]["origin"]["label"] == "Denver, CO (label)"
    assert response["Cache-Control"] == "private, max-age=300"
    assert response["Content-Type"] == "application/json; charset=utf-8"


def test_plan_without_a_recommendation_conflict_one_route_gets_only_route(client, world):
    world.router.handler = lambda points, alt, n: (
        osrm_body(timed_route(line(DENVER, SLC))) if len(points) == 2 else RouteNotFound()
    )
    plan = get(client).json()
    assert [w["code"] for w in plan["warnings"]] == ["fewer_than_three_routes"]
    assert plan["warnings"][0]["message"] == "Only 1 route was found for this trip."
    assert plan["recommendation"]["reason_code"] == "only_route"


def test_echo_is_trimmed_and_heatmap_query_is_ordered(client, world):
    plan = get(client, origin=" Denver, CO ").json()
    assert plan["request"]["origin"]["query"] == "Denver, CO"
    assert plan["heatmap_query"] == (
        "origin=Denver%2C%20CO&destination=Salt%20Lake%20City%2C%20UT&departure=2026-12-10T16%3A00"
        "&tz=America%2FDenver&weight_lb=35000"
    )


def test_repeated_weight_last_wins(client, world):
    plan = client.get(
        "/api/plan?origin=Denver,+CO&destination=Salt+Lake+City,+UT&departure=2026-12-10T16:00"
        "&tz=America/Denver&weight_lb=1&weight_lb=99999"
    ).json()
    assert plan["request"]["weight_lb"] == 99999
    assert plan["heatmap_query"].count("weight_lb") == 1 and "weight_lb=99999" in plan["heatmap_query"]


def test_identical_plan_twice_makes_no_second_upstream_call(client, world):
    first = get(client).json()
    routing_calls, weather_calls, geocode_calls = (
        len(world.router.calls),
        len(world.weather.spot_calls),
        len(world.geocoding.calls),
    )
    second = get(client).json()
    first["meta"].pop("timings_ms")
    second["meta"].pop("timings_ms")
    assert second == first
    assert (len(world.router.calls), len(world.weather.spot_calls), len(world.geocoding.calls)) == (
        routing_calls,
        weather_calls,
        geocode_calls,
    )


def test_deterministic_apart_from_timings(client, world):
    first = get(client).json()
    from django.core.cache import caches

    caches["default"].clear()
    second = get(client).json()
    for body in (first, second):
        body["meta"].pop("timings_ms")
    assert first == second


def test_heatmap_after_plan_makes_no_routing_or_geocoding_call(client, world):
    plan = get(client).json()
    routing, geocoding = len(world.router.calls), len(world.geocoding.calls)
    response = client.get("/api/heatmap?" + plan["heatmap_query"])
    assert response.status_code == 200
    assert (len(world.router.calls), len(world.geocoding.calls)) == (routing, geocoding)


def test_heatmap_contract_and_interval_is_ignored(client, world):
    first = get(client, "/api/heatmap", interval_mi="10").json()
    check_heatmap(first)
    second = get(client, "/api/heatmap").json()
    first["meta"].pop("timings_ms")
    second["meta"].pop("timings_ms")
    assert first == second
    assert first["start_utc"] == "2026-12-10T23:00:00Z"


def test_gaps_are_filled_with_one_warning(client, world):
    now_ts = int(world.clock.now().timestamp())
    holes = tuple(None if i in (32, 33) else 10.0 for i in range(24 * 14))
    world.weather.factory = lambda cell: calm_series(now_ts, wind=holes)
    plan = get(client).json()
    codes = [w["code"] for w in plan["warnings"]]
    assert codes.count("weather_gap_filled") == 1
    assert any(cp["weather"]["filled"] for r in plan["routes"] for cp in r["checkpoints"])


def test_missing_gusts_do_not_fail_the_plan(client, world):
    now_ts = int(world.clock.now().timestamp())
    world.weather.factory = lambda cell: calm_series(now_ts, gust=(None,) * (24 * 14))
    plan = get(client).json()
    assert plan["routes"][0]["checkpoints"][0]["weather"]["gust_mph"] is None


def test_beyond_forecast(client, world):
    now_ts = int(world.clock.now().timestamp())
    world.weather.factory = lambda cell: calm_series(now_ts, hours=24 * 3)
    error = error_of(get(client, departure="2026-12-15T08:00"), 422, "beyond_forecast")
    assert (
        error["message"]
        == "The weather forecast does not reach the end of this trip. Choose an earlier departure."
    )


def test_severe_on_recommended_route(client, world):
    now_ts = int(world.clock.now().timestamp())
    gale = 80.0  # km/h = 49.7 mph: Severe for any load; No Travel above 30,000 lb
    world.weather.factory = lambda cell: calm_series(now_ts, wind_kmh=gale)
    plan = get(client, weight_lb="25000").json()
    codes = [w["code"] for w in plan["warnings"]]
    assert "severe_on_recommended" in codes
    assert plan["recommendation"]["avoids_no_travel"] is True
    heavy = get(client, weight_lb="35000").json()
    assert "no_safe_route" in [w["code"] for w in heavy["warnings"]]
    assert heavy["recommendation"]["avoids_no_travel"] is False


# --- errors ------------------------------------------------------------------------------------


def test_validation_error(client, world):
    error = error_of(get(client, weight_lb="abc", origin=None), 400, "validation_error")
    assert error["message"] == "Some fields are not valid."
    assert error["fields"] == {
        "origin": "Enter an origin.",
        "weight_lb": "Enter a whole number from 0 to 150,000.",
    }


def test_unknown_api_path_is_json_404(client):
    error = error_of(client.get("/api/nope"), 404, "not_found")
    assert "message" in error


@pytest.mark.parametrize("path", ["/api/health", "/api/config", "/api/plan", "/api/heatmap"])
@pytest.mark.parametrize("method", ["post", "put", "patch", "delete"])
def test_only_get_is_allowed(client, path, method):
    response = getattr(client, method)(path)
    error_of(response, 405, "method_not_allowed")
    assert response["Allow"] == "GET, HEAD"


def test_both_places_unknown_in_one_422(client, world):
    error = error_of(get(client, origin="Atlantis, ZZ", destination="Nowhere, XX"), 422, "location_not_found")
    assert error["message"] == "We could not find one or more places."
    assert error["fields"] == {
        "origin": 'We could not find "Atlantis, ZZ". Try "City, ST" or "lat, lon".',
        "destination": 'We could not find "Nowhere, XX". Try "City, ST" or "lat, lon".',
    }
    assert len(world.router.calls) == 0


def test_one_unknown_place_uses_its_own_message(client, world):
    error = error_of(get(client, destination="Nowhere, XX"), 422, "location_not_found")
    assert list(error["fields"]) == ["destination"]
    assert error["message"] == error["fields"]["destination"]


def test_same_location_by_points(client, world):
    error = error_of(get(client, destination="39.7393, -104.9904"), 422, "same_location")
    assert error["message"] == "Origin and destination are the same place."
    assert set(error["fields"]) == {"origin", "destination"}


def test_zero_mile_route_is_same_location(client, world):
    world.router.handler = lambda *a: osrm_body(timed_route([DENVER, (DENVER[0] + 0.0001, DENVER[1])]))
    error_of(get(client), 422, "same_location")


def test_route_not_found(client, world):
    world.router.handler = lambda *a: {"code": "NoRoute"}
    error = error_of(get(client), 422, "route_not_found")
    assert error["message"] == "No road route connects these places."


def test_route_too_long(client, world):
    far = line((40.0, -60.0), (40.0, -130.0), step_mi=10.0)
    world.router.handler = lambda *a: osrm_body(timed_route(far))
    error = error_of(get(client), 422, "route_too_long")
    assert error["message"] == "This trip is longer than 3,000 miles. Please choose a shorter trip."


def test_no_road_hint(client, world):
    world.router.handler = lambda *a: osrm_body(timed_route(line(DENVER, SLC)), snap=(5.0, 9000.0))
    error = error_of(get(client, destination="40.76, -111.89"), 422, "location_not_found")
    assert error["fields"]["destination"] == (
        'There is no road within 5 miles of "40.76, -111.89". Check the order: lat, lon.'
    )
    error = error_of(get(client), 422, "location_not_found")
    assert error["fields"]["destination"] == 'There is no road within 5 miles of "Salt Lake City, UT".'


def test_no_segment_is_location_not_found(client, world):
    world.router.handler = lambda *a: NoSegment((0,))
    error_of(get(client), 422, "location_not_found")


def test_a_router_that_does_not_say_which_end_blames_the_one_off_this_continent(client, world):
    """OSRM refuses 0,0 without naming it: the message must not also say Denver has no road."""
    world.router.handler = lambda *a: NoSegment(())
    error = error_of(get(client, origin="0, 0"), 422, "location_not_found")
    assert list(error["fields"]) == ["origin"]
    assert error["fields"]["origin"].startswith('There is no road within 5 miles of "0, 0"')
    # With both ends plausible and no index, both are named, as before.
    error = error_of(get(client), 422, "location_not_found")
    assert sorted(error["fields"]) == ["destination", "origin"]


def test_upstream_error_and_timeout_bodies(client, world):
    world.router.handler = lambda *a: UpstreamError("routing")
    error = error_of(get(client), 502, "upstream_error")
    assert error["service"] == "routing"
    assert error["message"] == "The routing service is not available right now. Please try again later."
    world.router.handler = lambda *a: UpstreamTimeout("routing")
    error = error_of(get(client), 504, "upstream_timeout")
    assert error["message"] == "The routing service took too long. Please try again."


def test_weather_failure_message(client, world):
    def broken(cell):
        raise UpstreamError("weather")

    world.weather.factory = broken
    error = error_of(get(client), 502, "upstream_error")
    assert error["service"] == "weather"
    assert error["message"] == "The weather service is not available right now. Please try again later."


def test_internal_error_has_no_trace(client, world, caplog):
    def boom(cell):
        raise RuntimeError("secret internals Denver")

    world.weather.factory = boom
    client.raise_request_exception = False
    with caplog.at_level(logging.ERROR):
        response = get(client)
    error = error_of(response, 500, "internal_error")
    assert error["message"] == "Something went wrong on our side."
    assert "secret" not in response.content.decode()
    assert "Traceback" not in response.content.decode()


def test_a_heatmap_failure_leaves_the_plan_intact(client, world):
    plan_response = get(client)
    assert plan_response.status_code == 200

    def broken(cell):
        raise UpstreamError("weather")

    world.weather.factory = broken
    error_of(client.get("/api/heatmap?" + plan_response.json()["heatmap_query"]), 502, "upstream_error")
    assert get(client).status_code == 200  # plan served from its cache


def test_too_many_checkpoints_names_the_larger_intervals(client, world):
    far = line((40.0, -75.0), (40.0, -118.0), step_mi=10.0)  # about 2,200 mi: 3 identical routes would share
    world.router.handler = lambda points, alt, n: osrm_body(
        timed_route(far),
        timed_route([(la + 1.0, lo) for la, lo in far]),
        timed_route([(la - 1.0, lo) for la, lo in far]),
    )
    world.geocoding.places["east"] = far[0]
    world.geocoding.places["west"] = far[-1]
    response = get(client, origin="east", destination="west", interval_mi="10")
    error = error_of(response, 422, "too_many_checkpoints")
    assert error["message"] == "Checkpoints every 10 miles are too many for this trip. Choose 25 or 50 miles."
    assert error["fields"] == {"interval_mi": error["message"]}
    routing = len(world.router.calls)
    assert get(client, origin="east", destination="west", interval_mi="25").status_code == 200
    assert len(world.router.calls) == routing  # routes stay cached: the retry costs no routing call


# --- demo scenario ---------------------------------------------------------------------------------


def test_demo_scenario_uses_synthetic_weather_and_its_own_cache_key(client, world):
    live = get(client).json()
    demo = get(client, scenario="demo").json()
    assert demo["meta"]["weather_source"] == "synthetic"
    assert live["meta"]["weather_source"] == "open-meteo"
    assert demo["heatmap_query"].endswith("&scenario=demo")
    assert demo["request"]["scenario"] == "demo"
    check_plan(demo)
    error = error_of(get(client, scenario="x"), 400, "validation_error")
    assert error["fields"] == {"scenario": "Choose live or demo weather."}


def test_demo_scenario_heatmap_is_synthetic_too(client, world):
    heat = get(client, "/api/heatmap", scenario="demo").json()
    check_heatmap(heat)
    assert heat["meta"]["weather_source"] == "synthetic"


# --- security headers, logs, cookies -----------------------------------------------------------------


@pytest.mark.parametrize("path", ["/api/health", "/api/nope", "/", "/api/plan"])
def test_headers_on_every_response(client, world, path):
    response = client.get(path)
    assert "Set-Cookie" not in response
    assert response["Content-Security-Policy"] == (
        "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; style-src 'self'; "
        "script-src 'self'; connect-src 'self' https://metricas.matiasormeno.com.ar; "
        "object-src 'none'; frame-ancestors 'none'; "
        "base-uri 'self'; form-action 'self'"
    )
    assert response["X-Content-Type-Options"] == "nosniff"
    assert response["Referrer-Policy"] == "strict-origin-when-cross-origin"
    assert response["X-Frame-Options"] == "DENY"
    assert response["Permissions-Policy"] == "geolocation=(), camera=(), microphone=()"


def test_a_cached_plan_reports_its_own_timings(client, world):
    first = get(client).json()
    second = get(client).json()
    assert set(first["meta"]["timings_ms"]) == {
        "geocode",
        "routing",
        "elevation",
        "weather",
        "alerts",
        "total",
    }
    assert set(second["meta"]["timings_ms"]) == {"total"}
    assert second["routes"] == first["routes"]


def test_head_is_accepted_for_uptime_monitors(client):
    response = client.head("/api/health")
    assert response.status_code == 200
    assert response.content == b""


def test_a_host_that_is_not_allowed_gets_the_contract_error_even_over_https(client):
    for extra in ({}, {"secure": True}):
        response = client.get("/api/config", HTTP_HOST="evil.example", **extra)
        error_of(response, 400, "validation_error")
        assert response["Content-Security-Policy"]


def test_hsts_is_on_outside_development():
    import os
    import subprocess
    import sys

    env = {
        **os.environ,
        "DJANGO_DEBUG": "0",
        "DJANGO_SECRET_KEY": "x",
        "DJANGO_SETTINGS_MODULE": "config.settings",
    }
    code = (
        "from django.conf import settings as s; "
        "print(s.SECURE_HSTS_SECONDS, s.SECURE_HSTS_INCLUDE_SUBDOMAINS, s.SECURE_HSTS_PRELOAD)"
    )
    out = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True, check=True)
    assert out.stdout.split() == ["31536000", "False", "False"]


def test_root_without_a_build_is_plain_text(settings):
    from django.test import Client

    settings.WHITENOISE_ROOT = None  # independent of a frontend/dist built on this machine
    response = Client().get("/")
    assert response.status_code == 200
    assert response.content.decode() == "Frontend not built. Run npm run build in frontend/."
    assert response["Content-Type"].startswith("text/plain")


def test_logs_never_hold_place_names_or_query_strings(client, world, caplog):
    world.geocoding.places["123 main st, denver, co"] = DENVER
    with caplog.at_level(logging.DEBUG):
        get(client, origin="123 Main St, Denver, CO")
        get(client, origin="Atlantis, ZZ")
    text = " ".join(record.getMessage() for record in caplog.records).casefold()
    assert "main st" not in text and "atlantis" not in text and "origin=" not in text


def test_health_is_exempt_from_the_https_redirect(client, settings):
    settings.DEBUG = False
    settings.SECURE_SSL_REDIRECT = True
    assert client.get("/api/health").status_code == 200
    redirected = client.get("/api/config")
    assert redirected.status_code == 301
    assert redirected["Location"].startswith("https://")


def test_cache_errors_do_not_break_requests(client, world, monkeypatch):
    from django.core.cache import caches

    def boom(*args, **kwargs):
        raise RuntimeError("cache down")

    monkeypatch.setattr(caches["default"].__class__, "get", boom)
    monkeypatch.setattr(caches["default"].__class__, "set", boom)
    assert get(client).status_code == 200


def test_response_is_valid_json_without_nan(client, world):
    body = get(client).content.decode()
    assert "NaN" not in body and "Infinity" not in body
    json.loads(body)


def test_error_codes_equal_the_typescript_union():
    import re
    from pathlib import Path

    from planner import errors
    from planner.domain import weather_time  # noqa: F401  (registers WeatherIncomplete)

    def subclasses(cls):
        for sub in cls.__subclasses__():
            yield sub
            yield from subclasses(sub)

    codes = {cls.code for cls in subclasses(errors.ApiError)} | {errors.ApiError.code}
    types_ts = (Path(__file__).parents[2] / "frontend" / "src" / "api" / "types.ts").read_text(
        encoding="utf-8"
    )
    union = types_ts.split("export type ErrorCode =")[1].split(";")[0]
    assert codes == set(re.findall(r'"([a-z_]+)"', union))
    assert not codes & {"rate_limited", "upstream_busy"}


def test_three_disjoint_3000_mile_routes_fit_the_budget_and_stay_in_the_forecast(client, world):
    def long_route(offset):
        return line((39.0 + offset, -76.0), (39.0 + offset, -121.0), step_mi=10.0)

    world.router.handler = lambda *a: osrm_body(*(timed_route(long_route(o)) for o in (0.0, 1.5, -1.5)))
    world.geocoding.places["east"] = (39.0, -76.0)
    world.geocoding.places["west"] = (39.0, -121.0)
    plan = get(
        client, origin="east", destination="west", interval_mi="25", departure="2026-12-15T08:00"
    ).json()
    cells = set().union(*world.weather.spot_calls)
    assert len(cells) <= 363
    assert len(plan["routes"]) == 3
    assert all(r["distance_mi"] > 2000 for r in plan["routes"])
    heat = get(client, "/api/heatmap", origin="east", destination="west").json()
    check_heatmap(heat)


def test_four_concurrent_plans_all_answer_json(client, world):
    from concurrent.futures import ThreadPoolExecutor

    from django.test import Client

    def call(weight):
        response = Client().get("/api/plan", {**QUERY, "weight_lb": str(weight)})
        return response.status_code, response.json()

    with ThreadPoolExecutor(4) as pool:
        results = list(pool.map(call, (20000, 30000, 40000, 50000)))
    assert [status for status, _ in results] == [200] * 4
    assert [body["request"]["weight_lb"] for _, body in results] == [20000, 30000, 40000, 50000]


def test_errors_are_utf8_json_and_not_cached(client, world):
    response = get(client, origin=None)
    assert response["Content-Type"] == "application/json; charset=utf-8"
    assert response["Cache-Control"] == "no-store"
    assert client.get("/api/nope")["Content-Type"] == "application/json; charset=utf-8"


def test_plan_is_gzip_compressed(client, world):
    response = client.get("/api/plan", {**QUERY}, headers={"Accept-Encoding": "gzip"})
    assert response["Content-Encoding"] == "gzip"
    import gzip

    check_plan(json.loads(gzip.decompress(response.content)))


def test_built_frontend_is_served_with_the_security_headers(settings, tmp_path):
    from django.test import Client

    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>Spotter</title>", encoding="utf-8")
    (tmp_path / "assets" / "index-AbCd1234.js").write_text("console.log(1)", encoding="utf-8")
    settings.WHITENOISE_ROOT = str(tmp_path)
    client = Client()
    page = client.get("/")
    assert page.status_code == 200 and page["Content-Type"].startswith("text/html")
    asset = client.get("/assets/index-AbCd1234.js")
    assert asset.status_code == 200
    assert "immutable" in asset["Cache-Control"]
    for response in (page, asset):
        assert "frame-ancestors 'none'" in response["Content-Security-Policy"]
        assert response["X-Frame-Options"] == "DENY"
        assert "Set-Cookie" not in response


def test_precompressed_files_are_served_gzipped_and_the_places_list_is_text(settings, tmp_path):
    from django.test import Client
    from whitenoise.compress import Compressor

    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>Spotter</title>" * 20, encoding="utf-8")
    (tmp_path / "assets" / "index-AbCd1234.js").write_text("console.log(1);" * 200, encoding="utf-8")
    (tmp_path / "assets" / "places-us-AbCd1234.tsv").write_text(
        "Denver\tCO\t39.7\t-105.0\n" * 200, encoding="utf-8"
    )
    compressor = Compressor(use_brotli=False, log=lambda _: None, quiet=True)
    for path in tmp_path.rglob("*"):
        if path.is_file():
            compressor.compress(str(path))
    settings.WHITENOISE_ROOT = str(tmp_path)
    client = Client()
    for url in ("/assets/index-AbCd1234.js", "/assets/places-us-AbCd1234.tsv", "/"):
        packed = client.get(url, headers={"Accept-Encoding": "gzip"})
        assert packed["Content-Encoding"] == "gzip", url
        assert packed["Vary"] == "Accept-Encoding"
    tsv = client.get("/assets/places-us-AbCd1234.tsv", headers={"Accept-Encoding": "gzip"})
    assert tsv["Content-Type"].startswith("text/tab-separated-values")
    assert "Content-Encoding" not in client.get("/assets/index-AbCd1234.js")
