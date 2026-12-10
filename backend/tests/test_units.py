"""Units, half-up rounding and display truncation."""

from decimal import Decimal

import pytest

from planner.domain import units
from planner.domain.units import (
    cm_to_in_hr,
    display_precip,
    display_wind,
    kmh_to_mph,
    mm_to_in_hr,
    rhu,
    round_half_up,
    sanitize,
    trunc,
)

D = Decimal


def test_trunc_never_reaches_the_next_integer():
    assert trunc(D("24.979"), "1") == D("24")


def test_trunc_two_decimals():
    assert trunc(D("0.0984"), "0.01") == D("0.09")


def test_rhu_half_up_not_bankers_or_binary():
    assert rhu(0.285, "0.01") == D("0.29")  # Python round() gives 0.28
    assert rhu(0.125, "0.01") == D("0.13")


def test_rhu_ignores_binary_noise():
    assert rhu(2.675, "0.01") == D("2.68")  # Python round() gives 2.67
    assert rhu(100.04, "0.1") == D("100.0")
    assert rhu(100.05, "0.1") == D("100.1")


def test_kmh_to_mph_is_exact_not_rounded():
    value = kmh_to_mph(D("100"))
    assert str(value).startswith("62.1371")
    assert display_wind(value) == 62


def test_zeros():
    assert kmh_to_mph(0) == 0
    assert mm_to_in_hr(0, 0) == 0
    assert cm_to_in_hr(0) == 0


def test_rain_plus_showers_is_summed_in_decimal():
    in_hr = mm_to_in_hr(1.3, 1.2)
    assert in_hr == D("2.5") / D("25.4")
    assert str(trunc(in_hr, "0.01")) == "0.09"
    assert mm_to_in_hr(0.1, 0.2) == D("0.3") / D("25.4")  # 0.1 + 0.2 is exactly 0.3 in Decimal


def test_snow_is_truncated_for_display():
    snow = cm_to_in_hr(2.0)
    assert str(snow)[:6] == "0.7874"
    assert str(display_precip(snow, D("3.00"))) == "0.78"


def test_gusts_shown_truncated():
    assert display_wind(kmh_to_mph(106.2)) == 65  # 65.99 mph


@pytest.mark.parametrize("func", [kmh_to_mph, cm_to_in_hr])
def test_none_is_a_type_error(func):
    with pytest.raises(TypeError):
        func(None)


def test_none_in_rain_sum_is_a_type_error():
    with pytest.raises(TypeError):
        mm_to_in_hr(None, 0)
    with pytest.raises(TypeError):
        mm_to_in_hr(1.0, None)


def test_shown_value_never_reaches_a_level_the_exact_value_has_not():
    wind_bounds = [D(b) for b in (25, 35, 45, 55)]
    for tenth in range(0, 3001):  # 0.0 .. 300.0 km/h
        exact = kmh_to_mph(D(tenth) / 10)
        shown = D(display_wind(exact))
        for b in wind_bounds:
            assert (exact >= b) == (shown >= b), tenth
    rain_bounds = [D("0.10"), D("0.25"), D("0.50"), D("1.00")]
    for tenth in range(0, 1001):  # 0.0 .. 100.0 mm
        exact = mm_to_in_hr(D(tenth) / 10, 0)
        shown = trunc(exact, "0.01")
        for b in rain_bounds:
            assert (exact >= b) == (shown >= b), tenth
    snow_bounds = [D("0.50"), D("1.00"), D("2.00"), D("3.00")]
    for hundredth in range(0, 2001):  # 0.00 .. 20.00 cm
        exact = cm_to_in_hr(D(hundredth) / 100)
        shown = trunc(exact, "0.01")
        for b in snow_bounds:
            assert (exact >= b) == (shown >= b), hundredth


# --- dirty provider values ---------------------------------------------------------------


@pytest.mark.parametrize("raw", [None, float("nan"), float("inf"), float("-inf"), "abc", "", True, [], {}])
def test_unusable_values_are_null(raw):
    assert sanitize(raw) is None


def test_negative_is_zero_and_numbers_become_decimal():
    assert sanitize(-1.0) == D("0")
    assert sanitize(-0.0) == D("0")
    assert sanitize(12) == D("12")
    assert sanitize(0.1) == D("0.1")  # Decimal(str(value)), not the binary expansion
    assert sanitize(D("3.5")) == D("3.5")


# --- display of precipitation, including the strict-bound extra decimals ------------------

RAIN_BOUND = D("1.00")
SNOW_BOUND = D("3.00")


@pytest.mark.parametrize(
    ("exact", "bound", "shown"),
    [
        ("24.98", None, None),
        ("1.0039", RAIN_BOUND, "1.003"),
        ("3.0039", SNOW_BOUND, "3.003"),
        ("1.00049", RAIN_BOUND, "1.0004"),
        ("1.00000", RAIN_BOUND, "1.00"),  # Severe: the bound itself is not above the bound
        ("0.0984", RAIN_BOUND, "0.09"),
        ("1.0100", RAIN_BOUND, "1.01"),
        ("3.2", SNOW_BOUND, "3.20"),
        ("3.0010", SNOW_BOUND, "3.001"),
        ("1.00001", RAIN_BOUND, "1.0000"),  # cannot be shown above the bound with 4 decimals
    ],
)
def test_display_precip(exact, bound, shown):
    if bound is None:
        assert display_wind(D(exact)) == 24
    else:
        assert str(display_precip(D(exact), bound)) == shown


# --- compatibility helper used for outputs --------------------------------------------------------


def test_round_half_up_float_helper():
    assert round_half_up(0.125, 2) == 0.13
    assert round_half_up(24.5, 0) == 25
    assert round_half_up(2.675, 2) == 2.68
    assert round_half_up(100.04, 1) == 100.0
    assert round_half_up(0.0, 1) == 0.0
    assert isinstance(round_half_up(24.5, 0), int)
    assert units.METERS_PER_MILE == 1609.344
