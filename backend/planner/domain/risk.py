"""Risk bands, load rules and checkpoint classification.

The exact converted value is classified (half-open bands); the value shown to the user is truncated
(``units.display_*``). Inputs may be ``int``, ``float``, ``str`` or ``Decimal``; they are read as
``Decimal(str(value))``.
"""

from __future__ import annotations

from dataclasses import dataclass, field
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
# The same ranges as numbers, exactly as the sentences above print them (a test keeps both in step).
_WIND_RANGE_NUMS = {"moderate": ("25", "34"), "high": ("35", "44"), "severe": ("45", "54")}
_RAIN_RANGE_NUMS = {"moderate": ("0.10", "0.25"), "high": ("0.25", "0.50"), "severe": ("0.50", "1.00")}
_SNOW_RANGE_NUMS = {"moderate": ("0.5", "1.0"), "high": ("1.0", "2.0"), "severe": ("2.0", "3.0")}
# Lower edge of each level's band per variable; the band ends where the next level starts (None: open).
_BAND_EDGES = {
    "wind": {"moderate": "25", "high": "35", "severe": "45", "no_travel": "55"},
    "rain": {"moderate": "0.10", "high": "0.25", "severe": "0.50", "no_travel": "1.00"},
    "snow": {"moderate": "0.5", "high": "1.0", "severe": "2.0", "no_travel": "3.0"},
}
_UNITS = {"wind": "mph", "rain": "in/hr", "snow": "in/hr"}
_RANGE_NUMS = {"wind": _WIND_RANGE_NUMS, "rain": _RAIN_RANGE_NUMS, "snow": _SNOW_RANGE_NUMS}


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
    decider: dict | None = None  # which variable set the level and against which threshold (None: Low)
    reasons_data: list[dict] = field(default_factory=list)  # {code, params} twin of each reason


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


def _num(value: str | Decimal | int) -> int | float:
    """A band edge as a JSON number: whole numbers stay integers."""
    number = Decimal(str(value))
    return int(number) if number == number.to_integral_value() else float(number)


def _band(variable: str, level: str) -> dict:
    """``{level, min, max}``: `min` is inclusive; `max` is where the next level starts (None: open).

    The rain and snow No Travel edge is strict (`>`), so for their Severe band `max` itself still belongs
    to Severe.
    """
    edges = _BAND_EDGES[variable]
    if level == "no_travel":
        return {"level": level, "min": _num(edges[level]), "max": None}
    upper = LEVELS[SCORE[level] + 1]
    return {"level": level, "min": _num(edges[level]), "max": _num(edges[upper])}


def _decider(
    variable: str,
    shown: int | Decimal,
    table_level: str,
    final_level: str,
    load_rule: str,
    weight_lb: int,
) -> dict:
    band = _band(variable, table_level)
    load = None
    if load_rule == LOAD_RULE_NO_TRAVEL:
        load = {"weight_lb": weight_lb, "over_lb": _LOAD_NO_TRAVEL_ABOVE_LB}
    elif load_rule == LOAD_RULE_SEVERE:
        load = {"weight_lb": weight_lb, "over_lb": _LOAD_SEVERE_ABOVE_LB}
    return {
        "variable": variable,
        "value": _num(shown),
        "unit": _UNITS[variable],
        "level": final_level,
        "threshold": band["min"],
        "strict": variable != "wind" and table_level == "no_travel",
        "band": band,
        "load_rule": load_rule,
        "load": load,
    }


def _wind_data(wind_shown: int, table: str, after: str, load_rule: str, weight_lb: int) -> dict:
    if load_rule != LOAD_RULE_NONE:
        low, high = _WIND_RANGE_NUMS[table]  # a load rule only fires inside the High or Severe band
        over = _LOAD_NO_TRAVEL_ABOVE_LB if load_rule == LOAD_RULE_NO_TRAVEL else _LOAD_SEVERE_ABOVE_LB
        params = {
            "value": wind_shown,
            "from": _num(low),
            "to": _num(high),
            "weight_lb": weight_lb,
            "over_lb": over,
            "level": after,
        }
        return {"code": "wind_load_rule", "params": params}
    if after == "no_travel":
        return {"code": "wind_no_travel_any_load", "params": {"value": wind_shown}}
    low, high = _WIND_RANGE_NUMS[after]
    return {
        "code": "wind_band",
        "params": {"value": wind_shown, "from": _num(low), "to": _num(high), "level": after},
    }


def _precip_data(variable: str, shown: Decimal, level: str) -> dict:
    if level == "no_travel":
        over = _num(_BAND_EDGES[variable]["no_travel"])
        return {
            "code": "precip_no_travel",
            "params": {"variable": variable, "value": _num(shown), "over": over},
        }
    low, high = _RANGE_NUMS[variable][level]
    return {
        "code": "precip_band",
        "params": {
            "variable": variable,
            "value": _num(shown),
            "from": _num(low),
            "to": _num(high),
            "level": level,
        },
    }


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
    reasons_data: list[dict] = []
    decider: dict | None = None
    if score == 0:
        reasons.append("All conditions below risk thresholds.")
        reasons_data.append({"code": "all_clear", "params": {}})
    else:
        # Wind, rain, snow: every variable at the maximum is explained; the first one is "the decider".
        if SCORE[wind_after] == score:
            reasons.append(_wind_reason(wind_shown, wind_table, wind_after, load_rule, weight_lb))
            reasons_data.append(_wind_data(wind_shown, wind_table, wind_after, load_rule, weight_lb))
            decider = decider or _decider("wind", wind_shown, wind_table, wind_after, load_rule, weight_lb)
        if SCORE[rain_lvl] == score:
            reasons.append(_precip_reason("Rain", rain_shown, rain_lvl, _RAIN_RANGES, "over 1.00 in/hr"))
            reasons_data.append(_precip_data("rain", rain_shown, rain_lvl))
            decider = decider or _decider("rain", rain_shown, rain_lvl, rain_lvl, LOAD_RULE_NONE, weight_lb)
        if SCORE[snow_lvl] == score:
            reasons.append(_precip_reason("Snow", snow_shown, snow_lvl, _SNOW_RANGES, "over 3.0 in/hr"))
            reasons_data.append(_precip_data("snow", snow_shown, snow_lvl))
            decider = decider or _decider("snow", snow_shown, snow_lvl, snow_lvl, LOAD_RULE_NONE, weight_lb)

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
        decider=decider,
        reasons_data=reasons_data,
    )
