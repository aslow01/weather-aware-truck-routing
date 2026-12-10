"""Risk bands, load rules and checkpoint classification.

The exact converted value is classified (half-open bands); the value shown to the user is truncated
(``units.display_*``). Inputs may be ``int``, ``float``, ``str`` or ``Decimal``; they are read as
``Decimal(str(value))``.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from .units import Number, display_precip, display_wind, to_decimal

LEVELS: tuple[str, ...] = ("low", "moderate", "high", "severe", "no_travel")
SCORE: dict[str, int] = {name: i for i, name in enumerate(LEVELS)}
LABEL: dict[str, str] = {
    "low": "Low",
    "moderate": "Moderate",
    "high": "High",
    "severe": "Severe",
    "no_travel": "No Travel",
}

LOAD_RULE_NONE = "none"
LOAD_RULE_SEVERE = "severe_wind_35_44_over_40000_lb"
LOAD_RULE_NO_TRAVEL = "no_travel_wind_45_54_over_30000_lb"

# Lower bounds (inclusive) of moderate, high, severe and, for wind, no_travel.
_WIND_BOUNDS = tuple(Decimal(b) for b in ("25", "35", "45", "55"))
_RAIN_BOUNDS = tuple(Decimal(b) for b in ("0.10", "0.25", "0.50"))
_SNOW_BOUNDS = tuple(Decimal(b) for b in ("0.5", "1.0", "2.0"))
# Rain and snow No Travel bounds are strict (the brief writes ``>``).
RAIN_NO_TRAVEL_ABOVE = Decimal("1.00")
SNOW_NO_TRAVEL_ABOVE = Decimal("3.00")

_LOAD_NO_TRAVEL_ABOVE_LB = 30_000
_LOAD_SEVERE_ABOVE_LB = 40_000

_WIND_RANGES = {"moderate": "25–34 mph", "high": "35–44 mph", "severe": "45–54 mph"}
_RAIN_RANGES = {"moderate": "0.10–0.25 in/hr", "high": "0.25–0.50 in/hr", "severe": "0.50–1.00 in/hr"}
_SNOW_RANGES = {"moderate": "0.5–1.0 in/hr", "high": "1.0–2.0 in/hr", "severe": "2.0–3.0 in/hr"}


def _by_lower_bounds(value: Decimal, bounds: tuple[Decimal, ...]) -> int:
    score = 0
    for bound in bounds:
        if value >= bound:
            score += 1
    return score


def wind_level(mph: Number) -> str:
    """Level from the wind table alone (exact mph, lower bound inclusive)."""
    return LEVELS[_by_lower_bounds(to_decimal(mph), _WIND_BOUNDS)]


def rain_level(in_hr: Number) -> str:
    value = to_decimal(in_hr)
    if value > RAIN_NO_TRAVEL_ABOVE:
        return "no_travel"
    return LEVELS[_by_lower_bounds(value, _RAIN_BOUNDS)]


def snow_level(in_hr: Number) -> str:
    value = to_decimal(in_hr)
    if value > SNOW_NO_TRAVEL_ABOVE:
        return "no_travel"
    return LEVELS[_by_lower_bounds(value, _SNOW_BOUNDS)]


def apply_load_rule(wind_mph: Number, weight_lb: int) -> tuple[str, str]:
    """Return (wind level after load rules, load_rule id). The load can only raise the wind level.

    The brief says "more than", so exactly 30,000 / 40,000 lb never trigger a rule.
    """
    wind = to_decimal(wind_mph)
    table = wind_level(wind)
    if Decimal(45) <= wind < Decimal(55) and weight_lb > _LOAD_NO_TRAVEL_ABOVE_LB:
        return "no_travel", LOAD_RULE_NO_TRAVEL
    if Decimal(35) <= wind < Decimal(45) and weight_lb > _LOAD_SEVERE_ABOVE_LB:
        return "severe", LOAD_RULE_SEVERE
    return table, LOAD_RULE_NONE


def final_score(wind_mph: Number, rain_in_hr: Number, snow_in_hr: Number, weight_lb: int) -> int:
    """Final level score only (no reasons); used by the heatmap, which classifies thousands of cells."""
    wind_after, _ = apply_load_rule(wind_mph, weight_lb)
    return max(SCORE[wind_after], SCORE[rain_level(rain_in_hr)], SCORE[snow_level(snow_in_hr)])


@dataclass(frozen=True)
class Classification:
    """Result of classifying one slot: levels, rule, reasons and the truncated values to display."""

    levels: dict[str, str]  # wind_table, wind (after load), rain, snow
    load_rule: str
    level: str
    score: int
    reasons: list[str]
    wind_mph: int  # shown (truncated)
    gust_mph: int | None
    rain_in_hr: Decimal  # shown (truncated; extra decimals at the strict bound)
    snow_in_hr: Decimal


def _wind_reason(wind_shown: int, table: str, after: str, load_rule: str, weight_lb: int) -> str:
    if load_rule == LOAD_RULE_NO_TRAVEL:
        return (
            f"Wind {wind_shown} mph ({_WIND_RANGES[table]}) with {weight_lb:,} lb load "
            f"(over 30,000 lb) → {LABEL[after]}."
        )
    if load_rule == LOAD_RULE_SEVERE:
        return (
            f"Wind {wind_shown} mph ({_WIND_RANGES[table]}) with {weight_lb:,} lb load "
            f"(over 40,000 lb) → {LABEL[after]}."
        )
    if after == "no_travel":
        return f"Wind {wind_shown} mph (55 mph or more) → No Travel for any load."
    return f"Wind {wind_shown} mph ({_WIND_RANGES[after]}) → {LABEL[after]}."


def _precip_reason(name: str, shown: Decimal, level: str, ranges: dict[str, str], over: str) -> str:
    band = over if level == "no_travel" else ranges[level]
    return f"{name} {shown} in/hr ({band}) → {LABEL[level]}."


def classify_checkpoint(
    wind_mph: Number,
    rain_in_hr: Number,
    snow_in_hr: Number,
    weight_lb: int,
    gust_mph: Number | None = None,
) -> Classification:
    """Classify the exact values; ``level = max(wind after load, rain, snow)``; reasons for the maximum."""
    wind, rain, snow = to_decimal(wind_mph), to_decimal(rain_in_hr), to_decimal(snow_in_hr)
    wind_table = wind_level(wind)
    wind_after, load_rule = apply_load_rule(wind, weight_lb)
    rain_lvl, snow_lvl = rain_level(rain), snow_level(snow)
    score = max(SCORE[wind_after], SCORE[rain_lvl], SCORE[snow_lvl])

    wind_shown = display_wind(wind)
    rain_shown = display_precip(rain, RAIN_NO_TRAVEL_ABOVE)
    snow_shown = display_precip(snow, SNOW_NO_TRAVEL_ABOVE)

    reasons: list[str] = []
    if score == 0:
        reasons.append("All conditions below risk thresholds.")
    else:
        if SCORE[wind_after] == score:
            reasons.append(_wind_reason(wind_shown, wind_table, wind_after, load_rule, weight_lb))
        if SCORE[rain_lvl] == score:
            reasons.append(_precip_reason("Rain", rain_shown, rain_lvl, _RAIN_RANGES, "over 1.00 in/hr"))
        if SCORE[snow_lvl] == score:
            reasons.append(_precip_reason("Snow", snow_shown, snow_lvl, _SNOW_RANGES, "over 3.0 in/hr"))

    return Classification(
        levels={"wind_table": wind_table, "wind": wind_after, "rain": rain_lvl, "snow": snow_lvl},
        load_rule=load_rule,
        level=LEVELS[score],
        score=score,
        reasons=reasons,
        wind_mph=wind_shown,
        gust_mph=None if gust_mph is None else display_wind(to_decimal(gust_mph)),
        rain_in_hr=rain_shown,
        snow_in_hr=snow_shown,
    )
