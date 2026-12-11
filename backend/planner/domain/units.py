"""Conversions, half-up rounding and display truncation. Pure functions, no I/O.

Weather values and risk use ``Decimal(str(value))`` with the default 28-digit context. Nothing is rounded
before classification; the value shown to the user is truncated toward zero (``display_*``).
"""

from __future__ import annotations

import math
from decimal import ROUND_DOWN, ROUND_HALF_UP, Decimal

KM_PER_MILE = Decimal("1.609344")
MM_PER_INCH = Decimal("25.4")
CM_PER_INCH = Decimal("2.54")
METERS_PER_MILE = 1609.344
METERS_PER_FOOT = Decimal("0.3048")
MPH_TO_MPS = 0.44704


Number = int | float | str | Decimal


def to_decimal(value: Number) -> Decimal:
    """``Decimal(str(value))``; ``None`` (and anything else non-numeric) is a TypeError."""
    if isinstance(value, Decimal):
        return value
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        raise TypeError(f"expected a number, got {type(value).__name__}")
    return Decimal(str(value))


def rhu(value: Number, step: str | Decimal | int | float = 1) -> Decimal:
    """Round half up to ``step`` (``"0.01"``, ``"1"``, ``0.1`` ...). Never uses binary float rounding."""
    return to_decimal(value).quantize(to_decimal(step), rounding=ROUND_HALF_UP)


def trunc(value: Number, step: str | Decimal | int | float = 1) -> Decimal:
    """Truncate toward zero to ``step``."""
    return to_decimal(value).quantize(to_decimal(step), rounding=ROUND_DOWN)


def round_half_up(value: float, ndigits: int = 0) -> float | int:
    """Half-up rounding returning a float (an int when ``ndigits == 0``), for output fields."""
    rounded = rhu(value, Decimal(1).scaleb(-ndigits))
    return float(rounded) if ndigits > 0 else int(rounded)


# --- Provider values -----------------------------------------------------------------------------


def sanitize(value: object) -> Decimal | None:
    """A provider number as ``Decimal``: negative -> 0; NaN, Infinity, non-numeric -> ``None`` (2.1)."""
    if isinstance(value, bool) or not isinstance(value, int | float | Decimal):
        return None
    if isinstance(value, float) and not math.isfinite(value):
        return None
    number = value if isinstance(value, Decimal) else Decimal(str(value))
    if not number.is_finite():
        return None
    return Decimal(0) if number < 0 else number + 0  # "+ 0" turns -0 into 0


def sanitize_signed(value: object) -> Decimal | None:
    """Like ``sanitize`` but keeps negative numbers (temperatures); NaN, Infinity, text -> ``None``."""
    if isinstance(value, bool) or not isinstance(value, int | float | Decimal):
        return None
    if isinstance(value, float) and not math.isfinite(value):
        return None
    number = value if isinstance(value, Decimal) else Decimal(str(value))
    return number + 0 if number.is_finite() else None  # "+ 0" turns -0 into 0


# --- Conversions (exact; the result is classified as is) -----------------------------------------


def kmh_to_mph(kmh: Number) -> Decimal:
    return to_decimal(kmh) / KM_PER_MILE


def mm_to_in_hr(rain_mm: Number, showers_mm: Number = 0) -> Decimal:
    """Rain rate in inches per hour from ``rain + showers`` (sum in Decimal; never ``precipitation``)."""
    return (to_decimal(rain_mm) + to_decimal(showers_mm)) / MM_PER_INCH


def cm_to_in_hr(snow_cm: Number) -> Decimal:
    """Snow rate in inches per hour from snowfall (snow depth) in centimetres."""
    return to_decimal(snow_cm) / CM_PER_INCH


def c_to_f(celsius: Number) -> Decimal:
    """Degrees Celsius to Fahrenheit, exact (0 C is exactly 32 F)."""
    return to_decimal(celsius) * 9 / 5 + 32


def m_to_ft(meters: Number) -> Decimal:
    return to_decimal(meters) / METERS_PER_FOOT


def m_to_mi(meters: Number) -> Decimal:
    return to_decimal(meters) / Decimal(str(METERS_PER_MILE))


# --- Display (truncated; at a strict No Travel bound, extra decimals) ----------------------------


def display_wind(mph: Decimal) -> int:
    """Wind and gusts shown as whole miles per hour, truncated toward zero."""
    return int(trunc(mph, 1))


def display_precip(in_hr: Decimal, strict_bound: Decimal | None = None) -> Decimal:
    """Rain or snow shown with 2 decimals, truncated.

    When the exact value is strictly above ``strict_bound`` (the No Travel bound, 1.00 rain or 3.00 snow) but
    the truncated value equals the bound, one more decimal is shown (up to 4) until it is above the bound.
    """
    shown = trunc(in_hr, "0.01")
    if strict_bound is None or in_hr <= strict_bound:
        return shown
    for places in (3, 4):
        if shown > strict_bound:
            break
        shown = trunc(in_hr, Decimal(1).scaleb(-places))
    return shown


def to_x1000(in_hr: Decimal) -> int:
    """Integer thousandths of an inch per hour, truncated (heatmap arrays)."""
    return int(trunc(in_hr * 1000, 1))
