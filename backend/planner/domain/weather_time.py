"""Weather for an instant: the hour-slot rule and gap filling.

Open-Meteo stamps hourly records at the top of the hour ``H`` (UTC). Wind and gusts are instantaneous at
``H``; rain, showers and snowfall are totals for ``(H - 1 h, H]``. For an instant ``t`` and
``T = floor_hour(t)`` the truck is inside the slot ``[T, T + 1 h)``: precipitation comes from the record
stamped ``T + 1 h``, wind and gusts from ``max(record T, record T + 1 h)``. Missing values are filled from
the nearest hour within 2 hours (earlier first).
"""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal

from ..errors import BeyondForecast, UpstreamError
from . import advisories, solar
from .conditions import ICE_CODES, condition_key
from .models import Checkpoint, CheckpointWeather, RawConditions, SamplePoint, WeatherSeries
from .risk import Classification, classify_checkpoint
from .units import (
    c_to_f,
    cm_to_in_hr,
    kmh_to_mph,
    m_to_ft,
    m_to_mi,
    mm_to_in_hr,
    rhu,
    sanitize,
    sanitize_signed,
    trunc,
)

HOUR_S = 3600
FILL_HOURS = 2
CLEAR_VISIBILITY_MI = 10  # at this distance or more the interface shows nothing about visibility

__all__ = [
    "BeyondForecast",
    "WeatherIncomplete",
    "classify_slot",
    "conditions_for_slot",
    "display_extras",
    "evaluate_checkpoint",
    "floor_hour",
]


class WeatherIncomplete(UpstreamError):
    """Wind, rain or snowfall is missing and nothing within 2 hours fills it (502, service weather)."""

    def __init__(self) -> None:
        super().__init__("weather")


def floor_hour(ts: int) -> int:
    """The instant with minutes and seconds set to zero (UTC)."""
    return ts - ts % HOUR_S


def _lookup(
    series: WeatherSeries, values: Sequence[object], stamp: int, signed: bool = False
) -> Decimal | None:
    i = series.index.get(stamp)
    if i is None or i >= len(values):  # a column that was not requested is empty: every value is missing
        return None
    return sanitize_signed(values[i]) if signed else sanitize(values[i])


def _value(
    series: WeatherSeries, values: Sequence[object], stamp: int, signed: bool = False
) -> tuple[Decimal | None, bool]:
    """The value at ``stamp``, else the nearest non-null one within 2 hours (earlier on a tie); ``filled``."""
    found = _lookup(series, values, stamp, signed)
    if found is not None:
        return found, False
    for hours in range(1, FILL_HOURS + 1):
        for neighbor in (stamp - hours * HOUR_S, stamp + hours * HOUR_S):
            found = _lookup(series, values, neighbor, signed)
            if found is not None:
                return found, True
    return None, False


def _both_hours(
    series: WeatherSeries, values: Sequence[object], start: int, signed: bool = False
) -> list[Decimal]:
    """The values of the two records of the slot (gaps filled from the neighbors; none that stay missing)."""
    found = (_value(series, values, stamp, signed)[0] for stamp in (start, start + HOUR_S))
    return [v for v in found if v is not None]


def conditions_for_slot(series: WeatherSeries, ts: int) -> RawConditions:
    """Provider-unit conditions for the slot containing ``ts``.

    Raises ``BeyondForecast`` when a needed stamp is outside the series and ``WeatherIncomplete``
    when wind, rain or snowfall cannot be filled. Gusts that cannot be filled become ``None``;
    missing showers count as 0.
    """
    start = floor_hour(ts)
    end = start + HOUR_S
    if start < series.first_time or end > series.last_time:
        raise BeyondForecast()

    filled = False

    def need(values: Sequence[object], stamp: int) -> Decimal:
        nonlocal filled
        value, was_filled = _value(series, values, stamp)
        if value is None:
            raise WeatherIncomplete()
        filled = filled or was_filled
        return value

    wind = max(need(series.wind, start), need(series.wind, end))
    rain = need(series.rain, end)
    snow = need(series.snow, end)

    showers, was_filled = _value(series, series.showers, end)
    if showers is None:
        showers, was_filled = Decimal(0), True
    filled = filled or was_filled

    gusts = []
    for stamp in (start, end):
        gust, was_filled = _value(series, series.gust, stamp)
        if gust is not None:
            gusts.append(gust)
            filled = filled or was_filled

    # Detail columns (temperature, sky, visibility ...) are extras: a gap there never fails the slot and
    # never counts as a filled value, because they do not enter the risk level.
    temps = _both_hours(series, series.temp, start, signed=True)
    feels = _both_hours(series, series.apparent, start, signed=True)
    code_hours = [_value(series, series.code, stamp)[0] for stamp in (start, end)]
    codes = [int(c) for c in code_hours if c is not None]
    visibility = _both_hours(series, series.visibility, start)
    pops = _both_hours(series, series.pop, start)
    freezing = _both_hours(series, series.freezing, start)

    return RawConditions(
        wind_kmh=wind,
        gust_kmh=max(gusts) if gusts else None,
        rain_mm=rain + showers,
        snow_cm=snow,
        slot_ts=start,
        filled=filled,
        temp_c=min(temps) if temps else None,
        feels_c=min(feels) if feels else None,
        # The code of an hour describes the hour that ended at its stamp, as rain, showers and snowfall do:
        # the slot's code is the T + 1 record's, so a label never says "heavy snow" next to 0.00 in/hr.
        code=(int(code_hours[1]) if code_hours[1] is not None else codes[0]) if codes else None,
        freezing_precip=any(c in ICE_CODES for c in codes),
        visibility_m=min(visibility) if visibility else None,
        pop_pct=max(pops) if pops else None,
        freezing_m=min(freezing) if freezing else None,
    )


def display_extras(raw: RawConditions) -> dict[str, object]:
    """Temperature, sky, visibility, rain chance and freezing level in US units; ``None`` when unknown."""
    visibility = None
    if raw.visibility_m is not None:
        miles = m_to_mi(raw.visibility_m)
        visibility = None if miles >= CLEAR_VISIBILITY_MI else float(trunc(miles, "0.1"))
    return {
        "temp_f": None if raw.temp_c is None else int(rhu(c_to_f(raw.temp_c), 1)),
        "feels_like_f": None if raw.feels_c is None else int(rhu(c_to_f(raw.feels_c), 1)),
        "condition": None if raw.code is None else condition_key(raw.code),
        "visibility_mi": visibility,
        "precip_probability": None if raw.pop_pct is None else int(rhu(min(raw.pop_pct, 100), 1)),
        "freezing_level_ft": (
            None if raw.freezing_m is None else int(rhu(m_to_ft(raw.freezing_m) / 100, 1)) * 100
        ),
    }


def classify_slot(raw: RawConditions, weight_lb: int) -> Classification:
    """Convert a slot to rule-table units (exact) and classify it with the load rules."""
    return classify_checkpoint(
        kmh_to_mph(raw.wind_kmh),
        mm_to_in_hr(raw.rain_mm),
        cm_to_in_hr(raw.snow_cm),
        weight_lb,
        gust_mph=None if raw.gust_kmh is None else kmh_to_mph(raw.gust_kmh),
    )


def evaluate_checkpoint(point: SamplePoint, series: WeatherSeries, weight_lb: int) -> Checkpoint:
    """Weather at the checkpoint's ETA slot, classified. Raises what ``conditions_for_slot`` raises."""
    raw = conditions_for_slot(series, point.eta_ts)
    c = classify_slot(raw, weight_lb)
    flags = []
    if advisories.ice_possible(raw.temp_c, raw.rain_mm, raw.freezing_precip):
        flags.append(advisories.ICE)
    if advisories.high_gusts(c.gust_mph):
        flags.append(advisories.GUSTS)
    extras = display_extras(raw)
    if advisories.low_visibility(raw.visibility_m):
        flags.append(advisories.LOW_VISIBILITY)
    if advisories.snow_on_pass(point.high_point is not None, raw.snow_cm, extras["condition"]):  # type: ignore[arg-type]
        flags.append(advisories.SNOW_ON_PASS)
    return Checkpoint(
        point=point,
        weather=CheckpointWeather(
            forecast_ts=raw.slot_ts,
            wind_mph=c.wind_mph,
            gust_mph=c.gust_mph,
            rain_in_hr=c.rain_in_hr,
            snow_in_hr=c.snow_in_hr,
            filled=raw.filled,
            **extras,
            is_day=solar.is_day(point.lat, point.lon, point.eta_ts),
            advisories=tuple(flags),
        ),
        levels=c.levels,
        load_rule=c.load_rule,
        level=c.level,
        score=c.score,
        reasons=c.reasons,
        decider=c.decider,
        reasons_data=c.reasons_data,
    )
