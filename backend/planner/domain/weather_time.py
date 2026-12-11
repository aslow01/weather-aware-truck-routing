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
from .models import Checkpoint, CheckpointWeather, RawConditions, SamplePoint, WeatherSeries
from .risk import Classification, classify_checkpoint
from .units import cm_to_in_hr, kmh_to_mph, mm_to_in_hr, sanitize

HOUR_S = 3600
FILL_HOURS = 2

__all__ = [
    "BeyondForecast",
    "WeatherIncomplete",
    "classify_slot",
    "conditions_for_slot",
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


def _lookup(series: WeatherSeries, values: Sequence[object], stamp: int) -> Decimal | None:
    i = series.index.get(stamp)
    return None if i is None else sanitize(values[i])


def _value(series: WeatherSeries, values: Sequence[object], stamp: int) -> tuple[Decimal | None, bool]:
    """The value at ``stamp``, else the nearest non-null one within 2 hours (earlier on a tie); ``filled``."""
    found = _lookup(series, values, stamp)
    if found is not None:
        return found, False
    for hours in range(1, FILL_HOURS + 1):
        for neighbor in (stamp - hours * HOUR_S, stamp + hours * HOUR_S):
            found = _lookup(series, values, neighbor)
            if found is not None:
                return found, True
    return None, False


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

    return RawConditions(
        wind_kmh=wind,
        gust_kmh=max(gusts) if gusts else None,
        rain_mm=rain + showers,
        snow_cm=snow,
        slot_ts=start,
        filled=filled,
    )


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
    return Checkpoint(
        point=point,
        weather=CheckpointWeather(
            forecast_ts=raw.slot_ts,
            wind_mph=c.wind_mph,
            gust_mph=c.gust_mph,
            rain_in_hr=c.rain_in_hr,
            snow_in_hr=c.snow_in_hr,
            filled=raw.filled,
        ),
        levels=c.levels,
        load_rule=c.load_rule,
        level=c.level,
        score=c.score,
        reasons=c.reasons,
        decider=c.decider,
        reasons_data=c.reasons_data,
    )
