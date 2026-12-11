"""Adapters against fake sessions: Open-Meteo, OSRM, Nominatim, the HTTP helper and synthetic weather."""

from __future__ import annotations

import threading
from datetime import UTC, datetime

import pytest

from planner.clients import cache as wtr_cache
from planner.clients.base import Deadline, NoSegment
from planner.clients.nominatim import CachedGeocoder, HttpGeocodeTransport
from planner.clients.open_meteo import OpenMeteoProvider, cell_center, parse_series
from planner.clients.osrm import HttpOsrmTransport, OsrmRouter, build_request, parse_response, trim_steps
from planner.clients.synthetic_weather import SyntheticWeatherProvider
from planner.errors import RouteNotFound, UpstreamError, UpstreamTimeout
from planner.validation import LocationInput

from .fakes import (
    TIMEOUT,
    FakeClock,
    FakeResponse,
    FakeSession,
    deadline,
    openmeteo_entry,
    osrm_body,
    osrm_route,
)

AGENT = "weather-aware-truck-routing/test"
DENVER = {"lat": "39.7392364", "lon": "-104.984862", "display_name": "Denver, Colorado, United States"}


# --- Deadline -------------------------------------------------------------------------------


def test_read_timeout_is_capped_by_the_remaining_time():
    clock = FakeClock()
    d = Deadline(clock, 50)
    clock.advance(40)  # 10 s left
    assert d.timeout_for(20, "routing") == 9
    assert d.timeout_for(5, "routing") == 5


def test_under_one_second_left_does_not_call():
    clock = FakeClock()
    d = Deadline(clock, 50)
    clock.advance(49.2)
    session = FakeSession(FakeResponse(200, osrm_body()))
    transport = HttpOsrmTransport(AGENT, clock, session)
    with pytest.raises(UpstreamTimeout) as info:
        transport.fetch("/route/v1/driving/x", {}, d)
    assert info.value.service == "routing"
    assert session.calls == []


def test_detours_stop_under_fifteen_seconds():
    clock = FakeClock()
    d = Deadline(clock, 50)
    assert d.allows_detour()
    clock.advance(35.5)
    assert not d.allows_detour()


def test_deadline_stops_retries_that_cannot_finish():
    clock = FakeClock()
    d = Deadline(clock, 50)
    clock.advance(48.0)
    session = FakeSession(FakeResponse(503))
    transport = HttpOsrmTransport(AGENT, clock, session)
    with pytest.raises(UpstreamTimeout):
        transport.fetch("/p", {}, d)
    assert len(session.calls) == 1


# --- HTTP helper: retries and errors ---------------------------------------


def test_osrm_read_timeout_twice_is_a_gateway_timeout():
    clock = FakeClock()
    session = FakeSession(TIMEOUT)
    with pytest.raises(UpstreamTimeout) as info:
        HttpOsrmTransport(AGENT, clock, session).fetch("/p", {}, deadline(clock))
    assert info.value.status == 504
    assert info.value.service == "routing"
    assert info.value.message == "The routing service took too long. Please try again."
    assert len(session.calls) == 2


def test_nominatim_one_retry_then_success_or_502():
    clock = FakeClock()
    ok = FakeResponse(200, [DENVER])
    session = FakeSession(FakeResponse(503), ok)
    transport = HttpGeocodeTransport(AGENT, clock, session)
    assert transport.search("k", "Denver, CO", "us,ca", deadline(clock))["display_name"].startswith("Denver")
    failing = FakeSession(FakeResponse(503))
    with pytest.raises(UpstreamError) as info:
        HttpGeocodeTransport(AGENT, clock, failing).search("k", "Denver, CO", "us,ca", deadline(clock))
    assert info.value.status == 502
    assert info.value.service == "geocoding"
    assert len(failing.calls) == 2


def provider(session, clock=None, mode="live"):
    return OpenMeteoProvider(mode, AGENT, clock or FakeClock(), session)


def test_open_meteo_honors_retry_after_up_to_three_seconds():
    clock = FakeClock()
    session = FakeSession(FakeResponse(429, None, {"Retry-After": "2"}), FakeResponse(200, openmeteo_entry()))
    provider(session, clock).series([(800, -2100)], deadline(clock))
    assert clock.sleeps == [2.0]
    clock = FakeClock()
    session = FakeSession(
        FakeResponse(429, None, {"Retry-After": "30"}), FakeResponse(200, openmeteo_entry())
    )
    provider(session, clock).series([(801, -2100)], deadline(clock))
    assert clock.sleeps == [3.0]


def test_three_429_is_a_weather_502_that_says_the_service_is_busy():
    clock = FakeClock()
    with pytest.raises(UpstreamError) as info:
        provider(FakeSession(FakeResponse(429)), clock).series([(800, -2100)], deadline(clock))
    assert info.value.status == 502
    assert info.value.service == "weather"
    assert info.value.code == "upstream_limited"
    assert info.value.message == "The weather service is busy right now. Please try again in about a minute."


def test_open_meteo_backoff_half_then_one_and_a_half():
    clock = FakeClock()
    session = FakeSession(FakeResponse(500), FakeResponse(500), FakeResponse(200, openmeteo_entry()))
    provider(session, clock).series([(800, -2100)], deadline(clock))
    assert clock.sleeps == [0.5, 1.5]


def test_osrm_429_waits_two_seconds_then_one_retry():
    clock = FakeClock()
    session = FakeSession(FakeResponse(429), FakeResponse(200, osrm_body()))
    HttpOsrmTransport(AGENT, clock, session).fetch("/p", {}, deadline(clock))
    assert 2.0 in clock.sleeps
    assert len(session.calls) == 2


def test_forbidden_page_is_a_geocoding_502():
    clock = FakeClock()
    session = FakeSession(FakeResponse(403, "<html>blocked</html>"))
    with pytest.raises(UpstreamError) as info:
        HttpGeocodeTransport(AGENT, clock, session).search("k", "x", "us,ca", deadline(clock))
    assert info.value.service == "geocoding"
    assert "blocked" not in info.value.message
    assert len(session.calls) == 1


def test_timeouts_headers_and_no_redirects():
    clock = FakeClock()
    nominatim = FakeSession(FakeResponse(200, [DENVER]))
    HttpGeocodeTransport(AGENT, clock, nominatim).search("k", "Denver", "us,ca", deadline(clock))
    osrm = FakeSession(FakeResponse(200, osrm_body()))
    HttpOsrmTransport(AGENT, clock, osrm).fetch("/p", {}, deadline(clock))
    meteo = FakeSession(FakeResponse(200, openmeteo_entry()))
    provider(meteo, clock).series([(800, -2100)], deadline(clock))
    assert nominatim.calls[0]["timeout"] == (3.0, 8.0)
    assert osrm.calls[0]["timeout"] == (4.0, 20.0)
    assert meteo.calls[0]["timeout"] == (3.0, 15.0)
    for session in (nominatim, osrm, meteo):
        call = session.calls[0]
        assert call["allow_redirects"] is False
        assert call["headers"] == {"User-Agent": AGENT, "Accept-Language": "en"}


def test_non_json_body_is_an_upstream_error():
    clock = FakeClock()

    class Broken(FakeResponse):
        def json(self):
            raise ValueError("not json")

    with pytest.raises(UpstreamError):
        HttpOsrmTransport(AGENT, clock, FakeSession(Broken(200))).fetch("/p", {}, deadline(clock))


# --- Open-Meteo ---------------------------------------------------------------


def test_one_location_object_and_tc361_three_in_request_order():
    clock = FakeClock()
    one = provider(FakeSession(FakeResponse(200, openmeteo_entry())), clock).series(
        [(790, -2100)], deadline(clock)
    )
    assert list(one) == [(790, -2100)]
    entries = [openmeteo_entry(wind=10.0), openmeteo_entry(wind=20.0), openmeteo_entry(wind=30.0)]
    cells = [(802, -2100), (800, -2100), (801, -2100)]  # unsorted on purpose
    out = provider(FakeSession(FakeResponse(200, entries)), clock).series(cells, deadline(clock))
    assert [out[c].wind[0] for c in sorted(cells)] == [10.0, 20.0, 30.0]  # sorted request order


def test_250_cells_make_three_chunks_of_100_100_50():
    clock = FakeClock()
    sizes = []

    def handler(url, params):
        n = len(params["latitude"].split(","))
        sizes.append(n)
        return FakeResponse(200, [openmeteo_entry() for _ in range(n)])

    cells = [(800 + i, -2100) for i in range(250)]
    result = provider(FakeSession(handler=handler), clock).series(cells, deadline(clock))
    assert len(result) == 250
    assert sorted(sizes) == [50, 100, 100]


def test_request_parameters():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, openmeteo_entry()))
    provider(session, clock).series([(795, -2100)], deadline(clock))
    call = session.calls[0]
    assert call["url"] == "https://api.open-meteo.com/v1/forecast"
    params = call["params"]
    assert params["hourly"] == "wind_speed_10m,wind_gusts_10m,rain,showers,snowfall"
    assert (params["timezone"], params["timeformat"]) == ("auto", "unixtime")
    assert (params["past_days"], params["forecast_days"]) == ("1", "12")
    assert (params["latitude"], params["longitude"]) == ("39.75", "-105.00")


def test_wrong_units_are_rejected():
    entry = openmeteo_entry()
    entry["hourly_units"]["wind_speed_10m"] = "mp/h"
    with pytest.raises(UpstreamError) as info:
        parse_series(entry)
    assert info.value.service == "weather"


def test_same_cell_twice_is_one_request():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, openmeteo_entry()))
    p = provider(session, clock)
    p.series([(800, -2100)], deadline(clock))
    p.series([(800, -2100)], deadline(clock))
    assert len(session.calls) == 1


def test_cell_centers():
    from planner.clients.open_meteo import cell_of

    assert cell_center(cell_of(39.7392, -104.9903)) == (39.75, -105.0)
    assert cell_center(cell_of(39.724, -105.0))[0] == 39.70
    assert cell_center(cell_of(39.726, -105.0))[0] == 39.75


@pytest.mark.parametrize(
    "mutate",
    [
        lambda e: e["hourly"].pop("rain"),
        lambda e: e["hourly"].update(time=[]),
        lambda e: e["hourly"].update(rain=[0.0]),
        lambda e: e.pop("hourly_units"),
    ],
)
def test_malformed_weather_payloads_are_502(mutate):
    entry = openmeteo_entry()
    mutate(entry)
    clock = FakeClock()
    with pytest.raises(UpstreamError):
        provider(FakeSession(FakeResponse(200, entry)), clock).series([(800, -2100)], deadline(clock))


def test_fewer_series_than_cells_is_502():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, [openmeteo_entry()]))
    with pytest.raises(UpstreamError):
        provider(session, clock).series([(800, -2100), (801, -2100)], deadline(clock))


def test_nulls_and_nan_pass_through_as_none_or_float():
    entry = openmeteo_entry(rain=[None] * 24)
    assert parse_series(entry).rain[0] is None


def test_a_failed_chunk_keeps_the_good_ones_cached():
    clock = FakeClock()
    cells = [(800 + i, -2100) for i in range(150)]

    def handler(url, params):
        lats = params["latitude"].split(",")
        if lats[0] == "40.00":  # the first chunk (sorted) succeeds
            return FakeResponse(200, [openmeteo_entry() for _ in lats])
        return FakeResponse(500)

    session = FakeSession(handler=handler)
    with pytest.raises(UpstreamError):
        provider(session, clock).series(cells, deadline(clock))
    first_round = len(session.calls)
    session.handler = lambda url, params: FakeResponse(
        200, [openmeteo_entry() for _ in params["latitude"].split(",")]
    )
    session.calls.clear()
    provider(session, clock).series(cells, deadline(clock))
    assert len(session.calls) == 1  # only the failed chunk is fetched again
    assert first_round > 1


# --- OSRM -----------------------------------------------------


ROUTE = osrm_route([(39.7392, -104.9903), (40.0, -105.5), (40.76, -111.89)], summary="I 70, I 80")


def test_parse_legs_annotations_and_axis_order():
    parsed = parse_response(osrm_body(ROUTE, ROUTE))
    route = parsed.routes[0]
    assert route.coords[0] == (39.7392, -104.9903)  # [lon, lat] became (lat, lon)
    assert len(route.seg_dist_m) == 2
    assert route.distance_m == pytest.approx(sum(route.seg_dist_m))
    assert route.summaries == ("I 70", "I 80")
    assert parsed.snap_m == (5.0, 5.0)
    assert len(parsed.routes) == 2


def test_parse_steps_keeps_the_reference_name_and_length():
    route = osrm_route([(39.7392, -104.9903), (40.0, -105.5), (40.76, -111.89)])
    route["legs"][0]["steps"] = [
        {"name": "Valley Highway", "ref": "I 25", "distance": 1000.0, "mode": "driving", "geometry": {}},
        {"name": "", "distance": 500.5, "mode": "driving", "intersections": [{"x": 1}]},
        {"name": "Ferry", "ref": "", "distance": "bad"},
        "not a step",
    ]
    parsed = parse_response(osrm_body(route)).routes[0]
    assert [(s.ref, s.name, s.distance_m) for s in parsed.steps] == [
        ("I 25", "Valley Highway", 1000.0),
        ("", "", 500.5),
    ]


def test_a_route_without_steps_still_parses():
    assert parse_response(osrm_body(ROUTE)).routes[0].steps == ()


def test_the_transport_drops_step_geometry_before_anything_is_cached_or_recorded():
    body = osrm_body(osrm_route([(39.0, -104.0), (40.0, -105.0)]))
    body["routes"][0]["legs"][0]["steps"] = [
        {
            "name": "A",
            "ref": "I 70",
            "distance": 5.0,
            "duration": 4.0,
            "mode": "driving",
            "geometry": {"coordinates": [[1, 2]] * 50},
            "intersections": [{"lanes": []}] * 20,
            "maneuver": {"type": "turn"},
        }
    ]
    slim = trim_steps(body)
    assert slim["routes"][0]["legs"][0]["steps"] == [
        {"name": "A", "ref": "I 70", "distance": 5.0, "duration": 4.0, "mode": "driving"}
    ]
    assert body["routes"][0]["legs"][0]["steps"][0]["geometry"]  # the input is not modified


def test_no_route():
    with pytest.raises(RouteNotFound):
        parse_response({"code": "NoRoute", "message": "Impossible route"})


def test_no_segment_reports_the_failed_points():
    with pytest.raises(NoSegment) as info:
        parse_response({"code": "NoSegment", "message": "Could not find a matching segment for coordinate 1"})
    assert info.value.indexes == (1,)


def test_invalid_url_is_a_bad_place_not_an_outage():
    with pytest.raises(NoSegment) as info:
        parse_response({"code": "InvalidUrl", "message": "URL string malformed close to position 1"})
    assert info.value.indexes == ()


def test_request_url_shape():
    path, params = build_request([(39.7392, -104.9903), (40.76078, -111.89105)], alternatives=True)
    assert path == "/route/v1/driving/-104.99030,39.73920;-111.89105,40.76078"
    assert params == {
        "alternatives": "3",
        "overview": "full",
        "geometries": "geojson",
        "steps": "true",
        "annotations": "distance,duration",
    }
    assert build_request([(1.0, 2.0), (3.0, 4.0)], alternatives=False)[1]["alternatives"] == "false"


def test_osrm_malformed_payloads():
    with pytest.raises(RouteNotFound):
        parse_response({"code": "Ok", "routes": [], "waypoints": []})
    one_point = osrm_route([(39.0, -104.0), (39.0, -104.0)])
    one_point["geometry"]["coordinates"] = [[-104.0, 39.0]]
    with pytest.raises(RouteNotFound):
        parse_response(osrm_body(one_point))
    for bad in ({"code": "Ok"}, {"code": "InvalidQuery"}, {"code": "Ok", "routes": [{"geometry": 3}]}):
        with pytest.raises(UpstreamError):
            parse_response(bad)


def test_annotation_mismatch_falls_back_not_error():
    route = osrm_route([(39.0, -104.0), (39.5, -104.0), (40.0, -104.0)])
    route["legs"][0]["annotation"]["distance"] = route["legs"][0]["annotation"]["distance"][:1]
    parsed = parse_response(osrm_body(route)).routes[0]
    assert parsed.seg_dist_m is None
    assert parsed.seg_dur_s is None
    negative = osrm_route([(39.0, -104.0), (40.0, -104.0)])
    negative["legs"][0]["annotation"]["duration"] = [-1.0]
    assert parse_response(osrm_body(negative)).routes[0].seg_dur_s is None


def test_osrm_router_caches_ok_responses_and_not_errors():
    clock = FakeClock()
    ok = FakeSession(FakeResponse(200, osrm_body(ROUTE)))
    router = OsrmRouter(HttpOsrmTransport(AGENT, clock, ok), "live")
    points = [(39.7392, -104.9903), (40.76078, -111.89105)]
    router.route(points, True, deadline(clock))
    router.route(points, True, deadline(clock))
    assert len(ok.calls) == 1
    no_route = FakeSession(FakeResponse(400, {"code": "NoRoute"}))
    router = OsrmRouter(HttpOsrmTransport(AGENT, clock, no_route), "live")
    for _ in range(2):
        with pytest.raises(RouteNotFound):
            router.route([(1.0, 1.0), (2.0, 2.0)], True, deadline(clock))
    assert len(no_route.calls) == 2


# --- Nominatim ---------------------------------------------------------------------


def geocoder(session, clock=None, seeds=None, mode="live"):
    clock = clock or FakeClock()
    return CachedGeocoder(HttpGeocodeTransport(AGENT, clock, session), mode, "us,ca", seeds)


def test_parse_and_request_shape():
    session = FakeSession(FakeResponse(200, [DENVER]))
    place = geocoder(session).geocode(LocationInput("Denver, CO"), deadline())
    assert place.label == "Denver, Colorado, United States"
    assert (place.lat, place.lon) == (39.7392364, -104.984862)
    assert session.calls[0]["params"] == {
        "q": "Denver, CO",
        "format": "jsonv2",
        "limit": "5",
        "addressdetails": "1",
        "countrycodes": "us,ca",
    }


def test_not_found_is_none():
    assert (
        geocoder(FakeSession(FakeResponse(200, []))).geocode(LocationInput("Atlantis, ZZ"), deadline())
        is None
    )


def test_two_threads_respect_the_one_second_gap():
    clock = FakeClock()
    starts: list[float] = []

    def handler(url, params):
        starts.append(clock.monotonic())
        return FakeResponse(200, [DENVER])

    transport = HttpGeocodeTransport(AGENT, clock, FakeSession(handler=handler))
    threads = [
        threading.Thread(target=transport.search, args=(f"k{i}", f"Place {i}", "us,ca", deadline(clock)))
        for i in range(2)
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(starts) == 2
    assert abs(starts[1] - starts[0]) >= 1.0


def test_normalized_key_one_call_and_negative_cache():
    session = FakeSession(FakeResponse(200, [DENVER]))
    g = geocoder(session)
    g.geocode(LocationInput("  denver,   CO "), deadline())
    g.geocode(LocationInput("Denver, CO"), deadline())
    assert len(session.calls) == 1
    missing = FakeSession(FakeResponse(200, []))
    g = geocoder(missing)
    for _ in range(2):
        assert g.geocode(LocationInput("Atlantis, ZZ"), deadline()) is None
    assert len(missing.calls) == 1


def test_ttls_are_30_days_and_one_hour():
    assert wtr_cache.TTL_GEOCODE_S == 30 * 24 * 3600
    assert wtr_cache.TTL_GEOCODE_MISSING_S == 3600


def test_seeded_examples_need_no_nominatim():
    seeds = {"denver, co|us,ca": DENVER}
    session = FakeSession(TIMEOUT)
    g = geocoder(session, seeds=seeds)
    for text in ("Denver, CO", "denver, co"):
        assert g.geocode(LocationInput(text), deadline()).label.startswith("Denver")
    assert session.calls == []


def test_coordinates_never_call_the_geocoder():
    session = FakeSession(TIMEOUT)
    place = geocoder(session).geocode(LocationInput("39.7392, -104.9903", (39.7392, -104.9903)), deadline())
    assert (place.label, place.lat, place.lon) == ("39.73920, -104.99030", 39.7392, -104.9903)
    assert session.calls == []


@pytest.mark.parametrize(
    "result",
    [
        {"lat": "x", "lon": "1", "display_name": "a"},
        {"lat": "95", "lon": "1", "display_name": "a"},
        {"lat": "1", "lon": "1", "display_name": ""},
        {"lat": "nan", "lon": "1", "display_name": "a"},
        {},
    ],
)
def test_malformed_geocode_result(result):
    with pytest.raises(UpstreamError):
        geocoder(FakeSession(FakeResponse(200, [result]))).geocode(LocationInput("Somewhere"), deadline())


def test_cache_errors_are_misses(monkeypatch):
    from django.core.cache import caches

    def boom(*args, **kwargs):
        raise RuntimeError("cache down")

    monkeypatch.setattr(caches["default"].__class__, "get", boom)
    monkeypatch.setattr(caches["default"].__class__, "set", boom)
    session = FakeSession(FakeResponse(200, [DENVER]))
    assert geocoder(session).geocode(LocationInput("Denver, CO"), deadline()).label.startswith("Denver")


# --- Synthetic weather (2.14) --------------------------------------------------------------------------


ANCHOR = datetime(2026, 12, 10, 15, 0, tzinfo=UTC)


def cell_at(lat, lon):
    from planner.clients.open_meteo import cell_of

    return cell_of(lat, lon)


def test_synthetic_series_covers_24h_before_to_12_days_after_and_is_rounded():
    cell = cell_at(41.6, -106.2)
    series = SyntheticWeatherProvider(ANCHOR).series([cell])[cell]
    anchor_ts = int(ANCHOR.timestamp())
    assert series.times[0] == anchor_ts - 24 * 3600
    assert series.times[-1] == anchor_ts + 12 * 24 * 3600
    assert all(b - a == 3600 for a, b in zip(series.times, series.times[1:], strict=False))
    assert all(round(w, 1) == w for w in series.wind)


def test_synthetic_wyoming_wind_peaks_at_its_peak_hour_near_arlington():
    from planner.clients.synthetic_weather import WYOMING_WIND

    cell = cell_at(41.6, -106.2)
    series = SyntheticWeatherProvider(ANCHOR).series([cell])[cell]
    anchor_ts = int(ANCHOR.timestamp())
    peak = max(range(len(series.wind)), key=lambda i: series.wind[i])
    assert series.times[peak] == anchor_ts + int(WYOMING_WIND.peak_h) * 3600
    assert series.wind[peak] == pytest.approx(
        13 + WYOMING_WIND.amplitude, abs=3
    )  # km/h, No Travel for any load
    assert series.gust[peak] == pytest.approx(1.4 * series.wind[peak], abs=0.1)


def test_synthetic_is_calm_far_from_the_storms_and_deterministic():
    cell = cell_at(41.8, -87.6)  # Chicago
    provider = SyntheticWeatherProvider(ANCHOR)
    series = provider.series([cell])[cell]
    assert set(series.wind) == {13.0}
    assert set(series.gust) == {20.0}
    assert not any(series.rain) and not any(series.snow) and not any(series.showers)
    assert provider.series([cell])[cell] == series


def test_synthetic_snow_and_rain_storms():
    snow_cell, rain_cell = cell_at(39.65, -106.05), cell_at(39.6, -110.8)
    out = SyntheticWeatherProvider(ANCHOR).series([snow_cell, rain_cell])
    assert max(out[snow_cell].snow) == pytest.approx(7.0, abs=0.15)
    assert max(out[rain_cell].rain) == pytest.approx(15.2, abs=0.4)


def test_synthetic_anchor_is_floored_to_the_hour():
    odd = datetime(2026, 12, 10, 15, 37, tzinfo=UTC)
    cell = cell_at(41.6, -106.2)
    series = SyntheticWeatherProvider(odd).series([cell])[cell]
    assert all(t % 3600 == 0 for t in series.times)


def test_three_osrm_calls_are_at_least_one_second_apart():
    clock = FakeClock()
    starts = []

    def handler(url, params):
        starts.append(clock.monotonic())
        return FakeResponse(200, osrm_body())

    transport = HttpOsrmTransport(AGENT, clock, FakeSession(handler=handler))
    for _ in range(3):
        transport.fetch("/p", {}, deadline(clock))
    assert [b - a for a, b in zip(starts, starts[1:], strict=False)] == [1.0, 1.0]


def test_live_factory_seeds_the_example_places():
    from planner.clients import factory

    factory._live.clear()
    clients = factory.build_clients("live")
    place = clients.geocoder.geocode(LocationInput("  denver,  co"), deadline())
    assert place.label == "Denver, CO"
    assert place.full_label == "Denver, Colorado, United States"
    assert place.country == "US"
    assert clients.nws is not None
    assert clients.geocoder.geocode(LocationInput("Salt Lake City, UT"), deadline()).lat == pytest.approx(
        40.7596198
    )
    assert clients.mode == "live" and clients.weather.source == "open-meteo"


def test_demo_scenario_anchors_the_storms_at_the_current_hour():
    from dataclasses import replace

    from planner.clients import factory

    clients = factory.build_clients("live")
    clock = FakeClock(datetime(2026, 12, 10, 15, 37, tzinfo=UTC))
    demo = factory.for_scenario(replace(clients, clock=clock), "demo")
    assert demo.weather.source == "synthetic"
    cell = cell_at(41.6, -106.2)
    series = demo.weather.series([cell])[cell]
    assert series.times[0] == int(datetime(2026, 12, 9, 15, 0, tzinfo=UTC).timestamp())
    assert factory.for_scenario(clients, "live") is clients


def test_fixture_factory_uses_the_frozen_clock_and_recorded_files(settings):
    from planner.clients import factory

    settings.WTR_FIXED_NOW = "2026-12-10T15:00:00Z"
    clients = factory.build_clients("fixture")
    assert clients.mode == "fixture" and clients.weather.source == "synthetic"
    assert clients.clock.now() == datetime(2026, 12, 10, 15, 0, tzinfo=UTC)
    assert clients.geocoder.geocode(LocationInput("Chicago, IL"), deadline()).label.startswith("Chicago")


def test_the_series_carries_the_zone_the_provider_names():
    from planner.clients.open_meteo import parse_series

    entry = {**openmeteo_entry(), "timezone": "America/Denver"}
    assert parse_series(entry).tz == "America/Denver"
    for bad in (None, "Mars/Olympus", 5, "x" * 80):
        assert parse_series({**openmeteo_entry(), "timezone": bad}).tz is None
    assert parse_series(openmeteo_entry()).tz is None


def test_half_hour_stamps_of_a_half_hour_zone_are_moved_to_the_top_of_the_hour():
    from planner.clients.open_meteo import parse_series

    start = 1_796_873_400  # 2026-12-10 ... :30 UTC, as Open-Meteo stamps Newfoundland
    series = parse_series({**openmeteo_entry(start=start, hours=3), "timezone": "America/St_Johns"})
    assert [t % 3600 for t in series.times] == [0, 0, 0]
    assert series.times[1] - series.times[0] == 3600
