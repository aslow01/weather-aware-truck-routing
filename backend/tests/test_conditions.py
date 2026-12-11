"""WMO codes -> condition keys, which of two hours is worse, and the sun."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from planner.domain.conditions import (
    CONDITION_BY_CODE,
    ICE_CODES,
    SEVERITY_ORDER,
    condition_key,
    severity_rank,
)
from planner.domain.solar import is_day, sun_elevation_deg

WMO_CODES = (
    0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67,
    71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99,
)  # fmt: skip

EXPECTED = {
    0: "clear",
    1: "clear",
    2: "partly_cloudy",
    3: "overcast",
    45: "fog",
    48: "freezing_fog",
    51: "drizzle",
    53: "drizzle",
    55: "drizzle",
    56: "freezing_drizzle",
    57: "freezing_drizzle",
    61: "rain_light",
    63: "rain",
    65: "rain_heavy",
    66: "freezing_rain",
    67: "freezing_rain",
    71: "snow_light",
    73: "snow",
    75: "snow_heavy",
    77: "snow_light",
    80: "rain_light",
    81: "rain",
    82: "rain_heavy",
    85: "snow_light",
    86: "snow_heavy",
    95: "thunderstorm",
    96: "thunderstorm",
    99: "thunderstorm",
}


def test_the_table_covers_all_28_codes_and_nothing_else():
    assert len(WMO_CODES) == 28
    assert set(CONDITION_BY_CODE) == set(WMO_CODES)


@pytest.mark.parametrize("code", WMO_CODES)
def test_every_code_has_its_key(code):
    assert condition_key(code) == EXPECTED[code]
    assert condition_key(float(code)) == EXPECTED[code]  # Open-Meteo sends 3.0, not 3


def test_the_keys_are_the_ones_the_interface_translates():
    assert set(CONDITION_BY_CODE.values()) == set(SEVERITY_ORDER)
    assert len(SEVERITY_ORDER) == 15


@pytest.mark.parametrize("bad", [None, True, "3", 4, 100, 3.5, float("nan"), -1])
def test_unknown_or_malformed_codes_have_no_key(bad):
    assert condition_key(bad) is None


def test_freezing_rain_and_drizzle_codes_are_the_ice_codes():
    assert ICE_CODES == {56, 57, 66, 67}
    assert {condition_key(c) for c in ICE_CODES} == {"freezing_drizzle", "freezing_rain"}


def test_the_more_hazardous_condition_ranks_higher():
    def worse(a, b):
        return severity_rank(a) > severity_rank(b)

    assert worse("snow", "clear") and worse("snow_heavy", "freezing_rain") and worse("freezing_fog", "rain")
    assert worse("thunderstorm", "snow_heavy") and worse("rain_heavy", "rain")
    assert severity_rank(None) == -1 and severity_rank("overcast") > severity_rank(None)
    assert [severity_rank(k) for k in SEVERITY_ORDER] == list(range(15))


# --- The sun ---------------------------------------------------------------------------------------------


def utc(*parts):
    return datetime(*parts, tzinfo=UTC).timestamp()


DENVER = (39.7392, -104.9903)


def test_denver_sunrise_and_sunset_on_the_solstice_are_within_four_minutes():
    # NOAA: sunrise 7:17 and sunset 4:38 pm MST on 21 Dec 2026 (14:17Z and 23:38Z).
    assert not is_day(*DENVER, utc(2026, 12, 21, 14, 13))
    assert is_day(*DENVER, utc(2026, 12, 21, 14, 21))
    assert is_day(*DENVER, utc(2026, 12, 21, 23, 34))
    assert not is_day(*DENVER, utc(2026, 12, 21, 23, 42))


def test_noon_is_day_and_midnight_is_night_everywhere_in_the_us():
    for lat, lon in (DENVER, (47.6, -122.3), (25.8, -80.2), (64.8, -147.7)):
        local_noon_utc = 12 - lon / 15  # hours
        assert is_day(lat, lon, utc(2026, 6, 21, 0) + local_noon_utc * 3600)
    assert not is_day(*DENVER, utc(2026, 12, 21, 8, 0))  # 1 am MST


def test_sun_elevation_is_about_the_noon_value_on_the_equinox():
    # At the equator on the March equinox the sun is almost overhead at local noon.
    assert sun_elevation_deg(0.0, 0.0, utc(2026, 3, 20, 12, 0)) > 85
