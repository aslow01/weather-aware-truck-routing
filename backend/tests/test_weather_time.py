"""Hour-slot rule, gap filling and conversion to checkpoints."""

from datetime import UTC, datetime
from decimal import Decimal

import pytest

from planner.domain.models import SamplePoint, WeatherSeries
from planner.domain.weather_time import (
    BeyondForecast,
    WeatherIncomplete,
    classify_slot,
    conditions_for_slot,
    evaluate_checkpoint,
    floor_hour,
)

D = Decimal
H = 3600


def utc(h, m=0, day=10):
    return int(datetime(2026, 12, day, h, m, tzinfo=UTC).timestamp())


def series(first=12, last=20, **overrides):
    """Hourly records first:00..last:00 UTC on 2026-12-10; variables are dicts hour -> value (default 0)."""
    hours = range(first, last + 1)
    cols = {}
    for name in ("wind", "gust", "rain", "showers", "snow"):
        given = overrides.get(name, {})
        cols[name] = tuple(given.get(h, 0.0) if isinstance(given, dict) else given for h in hours)
    return WeatherSeries(times=tuple(utc(h) for h in hours), **cols)


def test_floor_hour():
    assert floor_hour(utc(14, 20)) == utc(14)
    assert floor_hour(utc(14)) == utc(14)
    assert floor_hour(utc(14, 59)) == utc(14)


def test_slot_rule_at_14_20():
    s = series(wind={14: 20, 15: 30}, rain={14: 9.9, 15: 2.5})
    raw = conditions_for_slot(s, utc(14, 20))
    assert raw.wind_kmh == D("30")
    assert raw.rain_mm == D("2.5")
    assert raw.slot_ts == utc(14)
    assert raw.filled is False


def test_whole_hour_uses_the_same_slot_as_14_20():
    s = series(wind={13: 80, 14: 40, 15: 20}, rain={13: 9.9, 14: 5.0, 15: 2.5})
    raw = conditions_for_slot(s, utc(14))
    assert raw.wind_kmh == D("40") and raw.rain_mm == D("2.5") and raw.slot_ts == utc(14)
    assert raw == conditions_for_slot(s, utc(14, 20))


def test_minute_edges():
    s = series(wind={13: 10, 14: 50, 15: 5}, rain={14: 1.1, 15: 2.2})
    a = conditions_for_slot(s, utc(13, 59))
    assert (a.slot_ts, a.wind_kmh, a.rain_mm) == (utc(13), D("50"), D("1.1"))
    b = conditions_for_slot(s, utc(14, 59))
    assert (b.slot_ts, b.wind_kmh, b.rain_mm) == (utc(14), D("50"), D("2.2"))


def test_wind_takes_the_max_with_the_slot_start():
    s = series(wind={14: 60, 15: 20})
    assert conditions_for_slot(s, utc(14, 30)).wind_kmh == D("60")


def test_null_rain_takes_the_earlier_neighbor_on_a_tie():
    s = series(rain={14: 1.0, 15: None, 16: 3.0})
    raw = conditions_for_slot(s, utc(14, 20))
    assert raw.rain_mm == D("1.0") and raw.filled is True


def test_fill_reaches_two_hours_and_no_further():
    near = series(rain={13: None, 14: None, 15: None, 16: None, 17: 4.0, 18: None})
    raw = conditions_for_slot(near, utc(14, 20))
    assert raw.rain_mm == D("4.0") and raw.filled is True
    far = series(rain={13: None, 14: None, 15: None, 16: None, 17: None, 18: 4.0})
    with pytest.raises(WeatherIncomplete) as err:
        conditions_for_slot(far, utc(14, 20))
    assert err.value.status == 502 and err.value.code == "upstream_error" and err.value.service == "weather"
    assert not isinstance(err.value, BeyondForecast)


def test_missing_timestamp_is_the_same_as_null():
    full = series()
    keep = [i for i, t in enumerate(full.times) if t != utc(15)]
    gappy = WeatherSeries(
        times=tuple(full.times[i] for i in keep),
        wind=tuple(full.wind[i] for i in keep),
        gust=tuple(full.gust[i] for i in keep),
        rain=tuple(5.0 if full.times[i] == utc(14) else 0.0 for i in keep),
        showers=tuple(full.showers[i] for i in keep),
        snow=tuple(full.snow[i] for i in keep),
    )
    raw = conditions_for_slot(gappy, utc(14, 20))
    assert raw.rain_mm == D("5.0") and raw.filled is True and raw.wind_kmh == D("0.0")


def test_gusts_use_the_same_max_rule():
    s = series(gust={14: 90, 15: 70})
    assert conditions_for_slot(s, utc(14, 20)).gust_kmh == D("90")


def test_outside_the_series_is_beyond_forecast():
    s = series(first=12, last=20)
    for ts in (utc(11, 30), utc(19, 30) + H):  # before the first record; slot needs a stamp after the last
        with pytest.raises(BeyondForecast):
            conditions_for_slot(s, ts)
    assert conditions_for_slot(s, utc(19, 30)).slot_ts == utc(19)  # the last slot uses the last record
    with pytest.raises(BeyondForecast):
        conditions_for_slot(s, utc(20, 0))  # slot 20:00 needs the 21:00 record


def test_slots_are_by_utc_only_across_a_dst_change_night():
    t = int(datetime(2027, 3, 14, 9, 30, tzinfo=UTC).timestamp())
    base = int(datetime(2027, 3, 14, 8, 0, tzinfo=UTC).timestamp())
    s = WeatherSeries(
        times=tuple(base + i * H for i in range(6)),
        wind=(1, 2, 3, 4, 5, 6),
        gust=(0,) * 6,
        rain=(0,) * 6,
        showers=(0,) * 6,
        snow=(0,) * 6,
    )
    raw = conditions_for_slot(s, t)
    assert raw.slot_ts == int(datetime(2027, 3, 14, 9, 0, tzinfo=UTC).timestamp())
    assert raw.wind_kmh == D("3")  # max(record 09:00 = 2, record 10:00 = 3)


def test_gusts_missing_everywhere_is_none_and_the_plan_goes_on():
    s = series(wind={14: 60.0}, gust={h: None for h in range(12, 21)})
    raw = conditions_for_slot(s, utc(14, 20))
    assert raw.gust_kmh is None and raw.filled is False
    c = classify_slot(raw, 35_000)
    assert c.gust_mph is None and c.level == "high"  # level from wind alone


def test_gusts_filled_from_a_neighbor_count_as_filled():
    s = series(gust={14: 50.0, 15: None})
    raw = conditions_for_slot(s, utc(14, 20))
    assert raw.gust_kmh == D("50.0") and raw.filled is True


def test_showers_missing_are_zero_and_the_slot_is_filled():
    s = series(rain={15: 2.6}, showers={h: None for h in range(12, 21)})
    raw = conditions_for_slot(s, utc(14, 20))
    assert raw.rain_mm == D("2.6") and raw.filled is True
    c = classify_slot(raw, 0)
    assert c.levels["rain"] == "moderate" and str(c.rain_in_hr) == "0.10"


def test_negative_wind_is_zero_and_nan_rain_is_filled_from_the_hour_before():
    s = series(wind={14: -1.0, 15: -1.0}, rain={14: 1.5, 15: float("nan")})
    raw = conditions_for_slot(s, utc(14, 20))
    assert raw.wind_kmh == D("0")
    assert raw.rain_mm == D("1.5") and raw.filled is True


@pytest.mark.parametrize("bad", ["x", float("inf"), True, [], {}])
def test_unusable_values_count_as_null(bad):
    s = series(rain={14: 1.5, 15: bad})
    raw = conditions_for_slot(s, utc(14, 20))
    assert raw.rain_mm == D("1.5") and raw.filled is True


def test_rain_and_showers_are_summed_exactly():
    s = series(rain={15: 0.1}, showers={15: 0.2})
    assert conditions_for_slot(s, utc(14, 20)).rain_mm == D("0.3")


def test_snow_missing_with_nothing_near_is_incomplete():
    s = series(snow={h: None for h in range(12, 21)})
    with pytest.raises(WeatherIncomplete):
        conditions_for_slot(s, utc(14, 20))


def test_wind_missing_with_nothing_near_is_incomplete():
    s = series(wind={h: None for h in range(12, 21)})
    with pytest.raises(WeatherIncomplete):
        conditions_for_slot(s, utc(14, 20))


# --- converting a slot to a checkpoint ----------------------------------------------------------------


def test_classify_slot_converts_units_and_classifies_the_exact_value():
    # 72.5 km/h is 45.049 mph: Severe (shown 45); 35,000 lb makes it No Travel through the load rule.
    s = series(wind={14: 72.5}, gust={14: 106.2}, snow={15: 0.28})
    raw = conditions_for_slot(s, utc(14, 20))
    c = classify_slot(raw, 35_000)
    assert (c.wind_mph, c.gust_mph) == (45, 65)
    assert c.levels["wind_table"] == "severe" and c.level == "no_travel"
    assert c.load_rule == "no_travel_wind_45_54_over_30000_lb"
    assert str(c.snow_in_hr) == "0.11"
    assert classify_slot(raw, 30_000).level == "severe"


def test_evaluate_checkpoint_builds_the_checkpoint():
    s = series(wind={14: 30.0, 15: 30.0}, rain={15: 6.4})  # 0.2520 in/hr -> High
    point = SamplePoint(
        index=3, lat=40.0, lon=-105.0, mile=75.0, represented_mi=25.0, driving_s=4000.0,
        eta_ts=utc(14, 20), slot_ts=utc(14),
    )  # fmt: skip
    cp = evaluate_checkpoint(point, s, 35_000)
    assert cp.point is point
    assert cp.weather.forecast_ts == utc(14)
    assert cp.weather.wind_mph == 18 and cp.weather.gust_mph == 0
    assert str(cp.weather.rain_in_hr) == "0.25" and cp.weather.filled is False
    assert cp.level == "high" and cp.score == 2
    assert cp.reasons == ["Rain 0.25 in/hr (0.25–0.50 in/hr) → High."]
