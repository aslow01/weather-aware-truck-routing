"""Temperature, sky, visibility, rain chance, freezing level and the advisories (ice, gusts)."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal

from planner.domain import advisories
from planner.domain.models import SamplePoint, WeatherSeries
from planner.domain.units import c_to_f, rhu, sanitize_signed
from planner.domain.weather_time import conditions_for_slot, display_extras, evaluate_checkpoint

T0 = int(datetime(2026, 12, 10, 12, 0, tzinfo=UTC).timestamp())
HOUR = 3600


def series(hours: int = 6, **columns) -> WeatherSeries:
    """Hourly series from 12:00Z; every column defaults to calm and can be replaced by a list or a number."""

    def col(value):
        if value is None:
            return (None,) * hours
        return (value,) * hours if isinstance(value, int | float) else tuple(value)

    core = {"wind": 10.0, "gust": 15.0, "rain": 0.0, "showers": 0.0, "snow": 0.0}
    detail = {}
    for name, value in columns.items():
        (detail if name in ("temp", "apparent", "code", "visibility", "pop", "freezing") else core)[name] = (
            value
        )
    return WeatherSeries(
        tuple(T0 + HOUR * i for i in range(hours)),
        col(core["wind"]),
        col(core["gust"]),
        col(core["rain"]),
        col(core["showers"]),
        col(core["snow"]),
        **{name: col(value) for name, value in detail.items()},
    )


def slot(s: WeatherSeries, hour: int = 2):
    """Conditions for the slot starting at 12:00Z + `hour` (records `hour` and `hour + 1`)."""
    return conditions_for_slot(s, T0 + hour * HOUR + 600)


def point(eta_offset_h: float = 2.2, lat: float = 39.74, lon: float = -104.99) -> SamplePoint:
    eta = T0 + int(eta_offset_h * HOUR)
    return SamplePoint(0, lat, lon, 0.0, 10.0, 0.0, eta, eta - eta % HOUR)


# --- Slot rules --------------------------------------------------------------------------------------------


def test_the_slot_takes_the_coldest_temperature_of_its_two_records():
    raw = slot(series(temp=[5, 5, 3.5, -1.5, 5, 5], apparent=[5, 5, 1, -6, 5, 5]))
    assert raw.temp_c == Decimal("-1.5")  # negative values survive
    assert raw.feels_c == Decimal("-6")


def test_the_slot_takes_the_code_of_the_hour_its_precipitation_comes_from():
    """Heavy snow in the hour that ended at the slot start must not label a slot that has no snow in it."""
    raw = slot(series(code=[0, 0, 75, 3, 0, 0], snow=[0, 0, 1.9, 0, 0, 0]))
    assert raw.snow_cm == 0 and raw.code == 3
    assert slot(series(code=[0, 0, 3, 75, 0, 0], snow=[0, 0, 0, 1.9, 0, 0])).code == 75


def test_a_missing_code_at_the_end_of_the_slot_falls_back_to_the_start():
    assert slot(series(code=[0, 0, 61, None, 0, 0])).code == 61


def test_the_slot_takes_the_lowest_visibility_and_the_highest_chance():
    s = series(
        code=[0, 0, 61, 75, 0, 0],
        visibility=[24000, 24000, 9000, 800, 24000, 24000],
        pop=[0, 0, 20, 70, 0, 0],
        freezing=[3000, 3000, 2500, 1200, 3000, 3000],
    )
    raw = slot(s)
    assert raw.visibility_m == 800
    assert raw.pop_pct == 70
    assert raw.freezing_m == 1200


def test_freezing_rain_in_either_hour_is_noticed_even_when_snow_is_worse():
    raw = slot(series(code=[0, 0, 66, 75, 0, 0]))
    assert raw.code == 75 and raw.freezing_precip is True
    assert slot(series(code=[0, 0, 61, 63, 0, 0])).freezing_precip is False


def test_a_missing_detail_column_is_not_an_error_and_not_a_gap_fill():
    raw = slot(series())
    assert (raw.temp_c, raw.feels_c, raw.code, raw.visibility_m, raw.pop_pct, raw.freezing_m) == (None,) * 6
    assert raw.filled is False
    extras = display_extras(raw)
    assert set(extras.values()) == {None}


def test_a_hole_in_a_detail_column_is_filled_from_the_nearest_hour_without_a_flag():
    raw = slot(series(temp=[1, 2, None, 4, 5, 6]))
    assert raw.temp_c == Decimal(
        2
    )  # hour 2 is missing: it takes hour 1 (earlier first), then the colder of 2 and 4
    assert raw.filled is False


# --- Display ---------------------------------------------------------------------------------------------


def test_the_temperature_shown_is_the_nearest_degree_not_a_warmer_one():
    """Rounding up made every reading about half a degree warmer than the model; the ice rule stays exact."""
    assert c_to_f(0) == Decimal(32)
    for celsius, shown in (("-0.1", 32), ("0.1", 32), ("-0.5", 31), ("-20", -4), ("-20.3", -5), ("-1.0", 30)):
        assert int(rhu(c_to_f(Decimal(celsius)), 1)) == shown, celsius


def test_display_extras_in_us_units():
    raw = slot(
        series(
            temp=-2.0,
            apparent=-7.5,
            code=75,
            visibility=500,
            pop=63,
            freezing=700,
        )
    )
    assert display_extras(raw) == {
        "temp_f": 28,  # 28.4 F, to the nearest degree
        "feels_like_f": 19,  # 18.5 F rounded half up
        "condition": "snow_heavy",
        "visibility_mi": 0.3,
        "precip_probability": 63,
        "freezing_level_ft": 2300,  # 2,296 ft to the nearest hundred
    }


def test_visibility_of_ten_miles_or_more_is_not_shown():
    assert display_extras(slot(series(visibility=16093.44)))["visibility_mi"] is None
    assert display_extras(slot(series(visibility=24140)))["visibility_mi"] is None
    assert display_extras(slot(series(visibility=16000)))["visibility_mi"] == 9.9


def test_negative_numbers_are_kept_for_temperatures_and_not_for_amounts():
    assert sanitize_signed(-12.5) == Decimal("-12.5")
    assert sanitize_signed(float("nan")) is None
    assert sanitize_signed("5") is None
    assert sanitize_signed(True) is None


def test_the_weather_of_a_checkpoint_carries_the_new_fields_and_the_day_flag():
    day = evaluate_checkpoint(point(4.2), series(temp=-3, apparent=-9, code=71, visibility=3000), 35000)
    w = day.weather
    assert (w.temp_f, w.feels_like_f, w.condition, w.visibility_mi) == (27, 16, "snow_light", 1.8)
    assert w.is_day is True  # 16:12Z is 9:12 am in Denver
    night = evaluate_checkpoint(point(-6.0 + 12), series(hours=24), 35000)
    assert night.weather.is_day is True  # 18:00Z, 11 am
    after_dark = evaluate_checkpoint(point(8.4), series(hours=24), 35000)  # 20:24Z = 1:24 pm: still day
    assert after_dark.weather.is_day is True
    late = evaluate_checkpoint(point(11.9), series(hours=24), 35000)  # 23:54Z = 4:54 pm MST: after sunset
    assert late.weather.is_day is False
    assert late.weather.temp_f is None and late.weather.condition is None  # not requested: nothing invented


# --- Ice and gusts: advisories that never touch the level -------------------------------------------------


def ice(temp_c, rain_mm=0.0, showers_mm=0.0, code=None):
    s = series(temp=temp_c, rain=rain_mm, showers=showers_mm, **({} if code is None else {"code": code}))
    cp = evaluate_checkpoint(point(), s, 35000)
    return advisories.ICE in cp.weather.advisories


def test_rain_at_32_f_or_colder_means_ice_and_the_limit_is_included():
    assert ice(0.0, rain_mm=0.2) is True  # exactly 32.0 F
    assert ice(-0.01, rain_mm=0.2) is True
    assert ice(0.01, rain_mm=0.2) is False  # 32.018 F
    assert ice(-5, showers_mm=0.1) is True  # showers count as rain


def test_no_rain_or_no_temperature_means_no_ice_unless_the_code_says_so():
    assert ice(-5, rain_mm=0.0) is False
    assert ice(None, rain_mm=1.0) is False
    assert ice(5.0, code=66) is True  # freezing rain, even on a warm reading and no rain amount
    assert ice(5.0, code=57) is True
    assert ice(-5.0, code=71) is False  # snow is not glaze


def test_ice_never_changes_the_level_the_score_or_the_reasons():
    plain = evaluate_checkpoint(point(), series(rain=2.0, wind=30.0), 35000)
    with_ice = evaluate_checkpoint(point(), series(rain=2.0, wind=30.0, temp=-3, code=66), 35000)
    assert advisories.ICE in with_ice.weather.advisories and advisories.ICE not in plain.weather.advisories
    assert (plain.level, plain.score, plain.levels, plain.reasons, plain.decider) == (
        with_ice.level,
        with_ice.score,
        with_ice.levels,
        with_ice.reasons,
        with_ice.decider,
    )


def test_a_gust_advisory_starts_at_50_mph_as_shown():
    def gust(kmh):
        cp = evaluate_checkpoint(point(), series(wind=20.0, gust=kmh), 35000)
        return cp.weather.gust_mph, advisories.GUSTS in cp.weather.advisories

    assert gust(80.46) == (49, False)  # 49.99 mph shows 49
    assert gust(80.47) == (50, True)  # 50.00 mph
    assert gust(110.0) == (68, True)


def test_gusts_do_not_change_the_level_either():
    calm = evaluate_checkpoint(point(), series(wind=20.0, gust=30.0), 35000)
    gusty = evaluate_checkpoint(point(), series(wind=20.0, gust=120.0), 35000)
    assert (calm.level, calm.score) == (gusty.level, gusty.score)
