"""What the nearest NWS station says right now: parsing, the choice of station, and the plan's "now" strip."""

from __future__ import annotations

import copy
import json
from datetime import UTC, datetime
from pathlib import Path

import pytest

from planner.clients.nws import NwsProvider
from planner.domain.observations import MAX_AGE_S, condition_of, parse_observation, station_ids
from planner.errors import UpstreamError

from .contract import check_plan
from .fakes import FakeClock, FakeNwsTransport, deadline
from .test_api import get

DATA = Path(__file__).parent / "data"
KFLG = json.loads((DATA / "nws_observation_kflg.json").read_text(encoding="utf-8"))
STATIONS = json.loads((DATA / "nws_stations_flagstaff.json").read_text(encoding="utf-8"))
OBSERVED = int(datetime(2026, 12, 11, 4, 57, tzinfo=UTC).timestamp())


def report(**overrides):
    body = copy.deepcopy(KFLG)
    body["properties"].update(overrides)
    return body


def quantity(value, unit="wmoUnit:degC"):
    return {"unitCode": unit, "value": value, "qualityControl": "V"}


def test_a_real_clear_cold_night_at_the_flagstaff_airport():
    seen = parse_observation(KFLG, OBSERVED + 600)
    assert seen is not None
    assert (seen.station, seen.temp_f, seen.feels_like_f, seen.condition) == ("KFLG", 25, 25, "clear")
    assert seen.visibility_mi is None  # 10 miles or more says nothing
    assert (seen.wind_mph, seen.gust_mph) == (0, None)
    assert seen.observed_ts == OBSERVED


def test_wind_chill_visibility_and_gusts_are_read_in_us_units():
    body = report(
        temperature=quantity(-10.0),
        windChill=quantity(-18.0),
        windSpeed=quantity(32.0, "wmoUnit:km_h-1"),
        windGust=quantity(56.0, "wmoUnit:km_h-1"),
        visibility=quantity(800.0, "wmoUnit:m"),
        presentWeather=[{"intensity": "heavy", "weather": "snow"}],
    )
    seen = parse_observation(body, OBSERVED)
    assert (seen.temp_f, seen.feels_like_f) == (14, 0)
    assert (seen.wind_mph, seen.gust_mph, seen.visibility_mi) == (19, 34, 0.4)
    assert seen.condition == "snow_heavy"


@pytest.mark.parametrize(
    ("present", "layers", "text", "expected"),
    [
        ([{"intensity": "light", "weather": "rain"}], [], "", "rain_light"),
        ([{"intensity": None, "weather": "snow"}], [], "", "snow"),
        ([{"intensity": None, "weather": "fog_mist"}], [], "", "fog"),
        ([{"intensity": None, "weather": "freezing_rain"}], [], "", "freezing_rain"),
        ([], [{"amount": "OVC"}, {"amount": "FEW"}], "", "overcast"),
        ([], [{"amount": "SCT"}], "", "partly_cloudy"),
        ([], [{"amount": "FEW"}], "", "clear"),
        ([], [], "Light Snow", "snow_light"),
        ([], [], "", "clear"),
        ([], None, "", None),
    ],
)
def test_the_conditions_of_a_report_use_the_present_weather_then_the_sky_then_the_words(
    present, layers, text, expected
):
    props = {"presentWeather": present, "textDescription": text}
    if layers is not None:
        props["cloudLayers"] = layers
    assert condition_of(props) == expected


@pytest.mark.parametrize(
    "body",
    [
        report(temperature=quantity(None)),  # no thermometer
        report(temperature=quantity(float("nan"))),
        report(temperature=quantity(900.0)),  # not a temperature
        report(timestamp="not a date"),
        report(stationId="../etc"),
        {"properties": None},
        [],
        None,
    ],
)
def test_a_report_that_cannot_be_trusted_is_nothing(body):
    assert parse_observation(body, OBSERVED + 60) is None


def test_an_old_report_is_not_now():
    assert parse_observation(KFLG, OBSERVED + MAX_AGE_S) is not None
    assert parse_observation(KFLG, OBSERVED + MAX_AGE_S + 1) is None
    assert parse_observation(KFLG, OBSERVED - 5) is None  # from the future: a broken clock somewhere


def test_station_ids_keep_the_nearest_first_and_only_plain_identifiers():
    assert station_ids(STATIONS) == ["KFLG", "AZT05", "F1362", "AU373"]
    assert station_ids({"features": [{"properties": {"stationIdentifier": "x/../y"}}]}) == []
    assert station_ids(None) == []


# --- the provider -----------------------------------------------------------------------------------------


def provider(transport, clock=None):
    from datetime import timedelta

    clock = clock or FakeClock(datetime(2026, 12, 11, 5, 5, tzinfo=UTC))
    assert OBSERVED < clock.now().timestamp() < OBSERVED + timedelta(hours=2).total_seconds()
    return NwsProvider(transport, "live", clock), clock


def test_the_first_station_with_a_fresh_report_speaks_and_the_answers_are_cached():
    transport = FakeNwsTransport(stations=STATIONS, observations={"KFLG": KFLG})
    nws, clock = provider(transport)
    first = nws.observation(35.1983, -111.6513, deadline(clock))
    assert first is not None and first.station == "KFLG"
    again = nws.observation(35.1983, -111.6513, deadline(clock))
    assert again == first
    assert len(transport.station_calls) == 1 and transport.observation_calls == ["KFLG"]


def test_a_station_without_a_report_hands_over_to_the_next():
    transport = FakeNwsTransport(stations=STATIONS, observations={"AZT05": report(stationId="AZT05")})
    nws, clock = provider(transport)
    seen = nws.observation(35.1983, -111.6513, deadline(clock))
    assert seen is not None and seen.station == "AZT05"
    assert transport.observation_calls == ["KFLG", "AZT05"]


def test_no_station_no_failure_and_no_report():
    nws, clock = provider(FakeNwsTransport(stations=None))
    assert nws.observation(60.0, -150.0, deadline(clock)) is None
    nws, clock = provider(FakeNwsTransport(stations=STATIONS, fail=UpstreamError("alerts")))
    assert nws.observation(35.0, -111.0, deadline(clock)) is None


# --- the plan ---------------------------------------------------------------------------------------------


def test_the_plan_shows_the_thermometer_where_there_is_one_and_the_forecast_where_not(client, world):
    from planner.clients.nws import NwsProvider

    def reading(station, celsius):
        return report(stationId=station, temperature=quantity(celsius), timestamp="2026-12-10T14:55:00+00:00")

    transport = FakeNwsTransport(
        stations=STATIONS, observations={"KFLG": reading("KFLG", -7.0), "AZT05": reading("AZT05", 2.0)}
    )
    world.nws = NwsProvider(transport, "live", world.clock)
    body = get(client).json()
    check_plan(body)
    now = body["conditions_now"]
    assert now["origin"]["source"] == "observed" and now["origin"]["station"] == "KFLG"
    assert now["origin"]["temp_f"] == 19 and now["origin"]["time_utc"] == "2026-12-10T14:55:00Z"
    assert now["destination"]["source"] == "observed"


def test_with_no_station_the_strip_is_the_forecast_as_before(client, world):
    body = get(client).json()
    check_plan(body)
    assert {body["conditions_now"][end]["source"] for end in ("origin", "destination")} == {"forecast"}
    assert body["conditions_now"]["origin"]["station"] is None
