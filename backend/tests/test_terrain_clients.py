"""Open-Meteo spots and elevation, the model run time, and the Overpass search for pass names. No network."""

from __future__ import annotations

from typing import Any

import pytest

from planner.clients import cache as wtr_cache
from planner.clients.base import NO_ELEVATION, Spot, WeatherRun
from planner.clients.open_meteo import (
    DETAIL_UNITS,
    DETAIL_VARIABLES,
    HttpElevationTransport,
    OpenMeteoElevation,
    OpenMeteoProvider,
    parse_series,
    spot_center,
    spot_of,
)
from planner.clients.overpass import (
    CachedPassNames,
    HttpOverpassTransport,
    build_pass_query,
    make_pass_key,
)
from planner.domain.passes import match_names, parse_passes
from planner.errors import UpstreamError

from .fakes import FakeClock, FakeResponse, FakeSession, deadline, openmeteo_entry

AGENT = "weather-aware-truck-routing/test"


def detail_entry(hours: int = 24, **overrides: Any) -> dict[str, Any]:
    entry = openmeteo_entry(hours=hours)
    entry["hourly_units"].update(DETAIL_UNITS)
    for name in DETAIL_VARIABLES:
        entry["hourly"][name] = [1.0] * hours
    entry["hourly"].update(overrides)
    return entry


def provider(session, clock=None, mode="live"):
    return OpenMeteoProvider(mode, AGENT, clock or FakeClock(), session)


# --- Spots ---------------------------------------------------------------------------------------------


def test_spots_are_a_hundredth_of_a_degree_with_the_elevation_to_10_m():
    spot = spot_of(47.4246, -121.4311, 921.4)
    assert spot == Spot(4742, -12143, 920)
    assert spot_center(spot) == (47.42, -121.43)
    assert spot_of(47.4246, -121.4311) == Spot(4742, -12143, NO_ELEVATION)
    assert spot_of(47.4246, -121.4311, 925.0).elev_m == 930  # half up to the next 10 m


def test_the_plan_request_asks_for_eleven_variables_at_the_spot_and_its_elevation():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, [detail_entry(), detail_entry()]))
    spots = [spot_of(47.4246, -121.4311, 921), spot_of(39.7392, -104.9903, 1610)]
    result = provider(session, clock).spot_series(spots, deadline(clock))
    assert set(result) == set(spots)
    params = session.calls[0]["params"]
    assert params["hourly"].split(",") == [
        "wind_speed_10m",
        "wind_gusts_10m",
        "rain",
        "showers",
        "snowfall",
        *DETAIL_VARIABLES,
    ]
    assert len(params["hourly"].split(",")) == 11
    # Spots go sorted: Denver (39.74) before the pass (47.42).
    assert (params["latitude"], params["longitude"]) == ("39.74,47.42", "-104.99,-121.43")
    assert params["elevation"] == "1610,920"


def test_without_a_profile_no_elevation_is_sent_and_a_mixed_chunk_turns_downscaling_off_for_the_gap():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, detail_entry()))
    provider(session, clock).spot_series([spot_of(40.0, -105.0)], deadline(clock))
    assert "elevation" not in session.calls[0]["params"]
    session = FakeSession(FakeResponse(200, [detail_entry(), detail_entry()]))
    provider(session, clock, mode="other").spot_series(
        [spot_of(40.0, -105.0), spot_of(41.0, -105.0, 2000)], deadline(clock)
    )
    assert session.calls[0]["params"]["elevation"] == "nan,2000"


def test_spot_series_carries_the_detail_columns_and_the_fetch_time_and_is_cached_by_elevation():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, detail_entry(temperature_2m=[-3.5] * 24)))
    p = provider(session, clock)
    spot = spot_of(40.0, -105.0, 2000)
    series = p.spot_series([spot], deadline(clock))[spot]
    assert series.temp[0] == -3.5 and len(series.code) == 24 and len(series.freezing) == 24
    assert series.fetched_ts == int(clock.now().timestamp())
    p.spot_series([spot], deadline(clock))
    assert len(session.calls) == 1  # cached
    p.spot_series([spot_of(40.0, -105.0, 2500)], deadline(clock))
    assert len(session.calls) == 2  # same place, another elevation: another forecast


def test_the_heatmap_request_is_unchanged_and_cells_and_spots_do_not_share_a_cache():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, openmeteo_entry()))
    provider(session, clock).series([(800, -2100)], deadline(clock))
    params = session.calls[0]["params"]
    assert params["hourly"] == "wind_speed_10m,wind_gusts_10m,rain,showers,snowfall"
    assert "elevation" not in params


def test_a_detail_column_with_another_unit_or_length_is_left_out_not_an_error():
    entry = detail_entry()
    entry["hourly_units"]["temperature_2m"] = "°F"
    del entry["hourly"]["visibility"]
    entry["hourly"]["weather_code"] = [3.0]
    series = parse_series(entry, detail=True)
    assert series.temp == () and series.visibility == () and series.code == ()
    assert len(series.apparent) == 24 and len(series.pop) == 24
    assert parse_series(detail_entry()).temp == ()  # not asked for: not read


def test_core_units_still_have_to_match_for_a_detail_request():
    entry = detail_entry()
    entry["hourly_units"]["snowfall"] = "inch"
    with pytest.raises(UpstreamError):
        parse_series(entry, detail=True)


# --- Model run -----------------------------------------------------------------------------------------


def test_the_model_run_time_comes_from_meta_json_and_is_cached():
    clock = FakeClock()
    body = {"last_run_initialisation_time": 1796950800, "last_run_availability_time": 1796956186}
    session = FakeSession(FakeResponse(200, body))
    p = provider(session, clock)
    assert p.run_info(deadline(clock)) == WeatherRun(1796950800, 1796956186)
    assert p.run_info(deadline(clock)) == WeatherRun(1796950800, 1796956186)
    assert len(session.calls) == 1
    assert session.calls[0]["url"] == "https://api.open-meteo.com/data/ncep_hrrr_conus/static/meta.json"


@pytest.mark.parametrize(
    "outcome", [FakeResponse(500), FakeResponse(200, {"nope": 1}), FakeResponse(200, "[")]
)
def test_a_run_time_that_cannot_be_read_is_none_and_never_raises(outcome):
    clock = FakeClock()
    assert provider(FakeSession(outcome), clock).run_info(deadline(clock)) is None
    assert wtr_cache.cache_get(wtr_cache.run_key("live")) is None  # failures are not remembered


def test_the_run_time_is_asked_once_with_no_retry():
    clock = FakeClock()
    session = FakeSession(FakeResponse(503))
    provider(session, clock).run_info(deadline(clock))
    assert len(session.calls) == 1


# --- Elevation -----------------------------------------------------------------------------------------


def elevation(session, clock, mode="live", base_url="https://api.open-meteo.com"):
    return OpenMeteoElevation(HttpElevationTransport(AGENT, clock, session, base_url=base_url), mode)


def echo_elevations(url, params):
    n = len(params["latitude"].split(","))
    return FakeResponse(200, {"elevation": [100.0 + i for i in range(n)]})


def test_points_are_rounded_deduplicated_and_sent_in_chunks_of_100():
    clock = FakeClock()
    session = FakeSession(handler=echo_elevations)
    points = [(40.0 + i * 0.01, -105.0) for i in range(230)]
    values = elevation(session, clock).elevations(points + points[:20], deadline(clock))
    assert len(values) == 250
    sizes = sorted(len(c["params"]["latitude"].split(",")) for c in session.calls)
    assert sizes == [30, 100, 100]
    assert session.calls[0]["url"] == "https://api.open-meteo.com/v1/elevation"
    assert values[230:] == values[:20]  # a repeated point gets the same answer


def test_coordinates_are_sent_with_four_decimals_and_answers_come_back_in_input_order():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, {"elevation": [1610.0, 921.0]}))
    out = elevation(session, clock).elevations(
        [(39.73924, -104.98486), (47.42461, -121.43112)], deadline(clock)
    )
    assert out == [1610.0, 921.0]
    params = session.calls[0]["params"]
    assert (params["latitude"], params["longitude"]) == ("39.7392,47.4246", "-104.9849,-121.4311")


def test_elevations_are_cached_per_chunk():
    clock = FakeClock()
    session = FakeSession(handler=echo_elevations)
    p = elevation(session, clock)
    points = [(40.0, -105.0), (40.1, -105.0)]
    p.elevations(points, deadline(clock))
    p.elevations(points, deadline(clock))
    assert len(session.calls) == 1


@pytest.mark.parametrize(
    "body",
    [
        {"elevation": [1.0]},
        {"elevation": "x"},
        {"error": True},
        [1.0, 2.0],
        {"elevation": [1.0, None]},
        # json.loads accepts NaN and Infinity; a number like these is not ground
        {"elevation": [float("nan"), 1.0]},
        {"elevation": [float("inf"), 1.0]},
        {"elevation": [1e308, 1.0]},
        {"elevation": [99999.0, 1.0]},
        {"elevation": [-9000.0, 1.0]},
    ],
)
def test_a_bad_elevation_answer_is_a_502_of_the_elevation_service(body):
    clock = FakeClock()
    with pytest.raises(UpstreamError) as info:
        elevation(FakeSession(FakeResponse(200, body)), clock).elevations(
            [(40.0, -105.0), (40.1, -105.0)], deadline(clock)
        )
    assert info.value.service == "elevation"


def test_the_elevation_limit_is_a_502_after_one_short_retry():
    clock = FakeClock()
    session = FakeSession(FakeResponse(429, None, {"Retry-After": "22"}))
    with pytest.raises(UpstreamError):
        elevation(session, clock).elevations([(40.0, -105.0)], deadline(clock))
    assert len(session.calls) == 2
    assert clock.sleeps == [2.0]  # never waits the 22 s the server asks for


def test_elevation_goes_through_the_relay_base_url():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, {"elevation": [5.0]}))
    elevation(session, clock, base_url="https://clima.example.test").elevations(
        [(40.0, -105.0)], deadline(clock)
    )
    assert session.calls[0]["url"] == "https://clima.example.test/v1/elevation"


# --- Pass names ----------------------------------------------------------------------------------------


def node(osm_id, lat, lon, **tags):
    return {"type": "node", "id": osm_id, "lat": lat, "lon": lon, "tags": tags}


SNOQUALMIE = node(1, 47.4246, -121.4160, mountain_pass="yes", name="Snoqualmie Pass")
SADDLE = node(2, 47.4300, -121.4300, natural="saddle", name="Some Saddle")
UNNAMED = node(3, 47.4246, -121.4311, mountain_pass="yes")


def test_the_pass_query_names_every_point_once_and_asks_for_tags_only():
    key = make_pass_key([(47.4246, -121.4311), (39.7392, -104.9903), (47.4246, -121.4311)])
    assert key.points == ((39.739, -104.99), (47.425, -121.431))
    assert key.text == "passes:39.739,-104.990;47.425,-121.431"
    query = build_pass_query(key, 10)
    assert query.startswith("[out:json][timeout:10];(")
    assert query.endswith(");out tags center 200;")
    assert query.count('node["mountain_pass"="yes"]["name"](') == 2
    assert query.count('node["natural"="saddle"]["name"](') == 2
    assert "around" not in query  # a bounding box is the fast shape on the public servers
    # 5 km around (39.739, -104.990): 0.0449 degrees of latitude, 0.0584 of longitude at this latitude.
    assert '["name"](39.6941,-105.0484,39.7839,-104.9316);' in query


def test_parse_passes_keeps_named_passes_and_saddles_and_cleans_names():
    body = {
        "elements": [
            SNOQUALMIE,
            SADDLE,
            UNNAMED,
            node(4, 1.0, 2.0, highway="residential", name="Main Street"),
            node(5, 47.0, -121.0, mountain_pass="yes", name="  Ann\u200b  Pass\x00\n"),
            node(6, 47.0, -121.0, mountain_pass="yes", name="Pasa", **{"name:en": "Pass of Eng"}),
            {
                "type": "way",
                "id": 7,
                "center": {"lat": 47.1, "lon": -121.1},
                "tags": {"mountain_pass": "yes", "name": "Way Pass"},
            },
            {"type": "node", "id": 8, "lat": "x", "lon": 2, "tags": {"mountain_pass": "yes", "name": "Bad"}},
            "garbage",
        ]
    }
    found = parse_passes(body)
    assert [(k, n) for k, n, _, _ in found] == [
        ("pass", "Snoqualmie Pass"),
        ("saddle", "Some Saddle"),
        ("pass", "Ann Pass"),
        ("pass", "Pass of Eng"),
        ("pass", "Way Pass"),
    ]
    with pytest.raises(ValueError):
        parse_passes({"remark": "x"})


def test_a_point_gets_the_nearest_named_pass_and_a_saddle_only_when_no_pass_is_near():
    found = parse_passes({"elements": [SNOQUALMIE, SADDLE]})
    crest = (47.4246, -121.4311)  # 0.8 mi from the pass node, 0.7 mi from the saddle
    assert match_names([crest], found) == {crest: "Snoqualmie Pass"}
    assert match_names([crest], parse_passes({"elements": [SADDLE]})) == {crest: "Some Saddle"}
    far = (47.9, -121.4)
    assert match_names([far], found) == {}


def make_cached_names(session, clock, mode="live"):
    transport = HttpOverpassTransport(AGENT, clock, ("https://one.test",), session)
    return CachedPassNames(transport, mode)


def test_pass_names_are_one_search_cached_for_a_day_even_when_empty():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, {"elements": [SNOQUALMIE]}))
    names = make_cached_names(session, clock)
    crest = (47.4246, -121.4311)
    assert names.names([crest], deadline(clock)) == {(47.425, -121.431): "Snoqualmie Pass"}
    names.names([crest], deadline(clock))
    assert len(session.calls) == 1
    empty = make_cached_names(FakeSession(FakeResponse(200, {"elements": []})), clock, mode="other")
    assert empty.names([(40.0, -105.0)], deadline(clock)) == {}
    assert empty.names([(40.0, -105.0)], deadline(clock)) == {}


def test_pass_names_with_no_points_make_no_call():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, {"elements": []}))
    assert make_cached_names(session, clock).names([], deadline(clock)) == {}
    assert session.calls == []


def test_a_failed_pass_search_raises_and_is_not_cached():
    clock = FakeClock()
    session = FakeSession(
        FakeResponse(200, {"remark": "runtime error: Query timed out"}), FakeResponse(200, {"elements": []})
    )
    names = make_cached_names(session, clock)
    with pytest.raises(UpstreamError):
        names.names([(40.0, -105.0)], deadline(clock))
    assert names.names([(40.0, -105.0)], deadline(clock)) == {}  # the next try asks again
