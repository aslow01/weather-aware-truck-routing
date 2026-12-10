"""Risk bands, load rules, reasons."""

import json
from decimal import Decimal
from pathlib import Path

import pytest

from planner.domain import risk
from planner.domain.units import cm_to_in_hr, kmh_to_mph, mm_to_in_hr

L, M, H, S, NT = risk.LEVELS
D = Decimal

SHARED = Path(__file__).resolve().parents[2] / "shared" / "risk-cases.json"


def classify(wind=0, rain=0, snow=0, lb=0):
    return risk.classify_checkpoint(wind, rain, snow, lb)


# --- Table A: bands on the bounds ---------------


@pytest.mark.parametrize(
    ("mph", "level"),
    [(0, L), (24, L), (25, M), (34, M), (35, H), (44, H), (45, S), (54, S), (55, NT), (120, NT)],
)
def test_wind_bands_table_a(mph, level):
    assert risk.wind_level(mph) == level
    assert classify(wind=mph).level == level  # load 0: no rule


@pytest.mark.parametrize(
    ("rate", "level"),
    [("0.00", L), ("0.09", L), ("0.10", M), ("0.24", M), ("0.25", H), ("0.49", H), ("0.50", S),
     ("0.99", S), ("1.00", S), ("1.01", NT), ("5.00", NT)],
)  # fmt: skip
def test_rain_bands_table_a(rate, level):
    assert risk.rain_level(rate) == level
    assert classify(rain=rate).levels["rain"] == level


@pytest.mark.parametrize(
    ("rate", "level"),
    [("0.00", L), ("0.49", L), ("0.50", M), ("0.99", M), ("1.00", H), ("1.99", H), ("2.00", S),
     ("2.99", S), ("3.00", S), ("3.01", NT), ("10.00", NT)],
)  # fmt: skip
def test_snow_bands_table_a(rate, level):
    assert risk.snow_level(rate) == level
    assert classify(snow=rate).levels["snow"] == level


def test_scores_and_order():
    assert [risk.SCORE[x] for x in risk.LEVELS] == [0, 1, 2, 3, 4]


# --- Table B: exact values on provider precision --


@pytest.mark.parametrize(
    ("mph", "level", "shown"),
    [("24.5", L, 24), ("25.0", M, 25), ("34.5", M, 34), ("35.0", H, 35), ("44.5", H, 44), ("45.0", S, 45),
     ("54.5", S, 54), ("55.0", NT, 55), ("24.99", L, 24), ("54.99", S, 54)],
)  # fmt: skip
def test_wind_exact_values_classified_and_shown_truncated(mph, level, shown):
    c = classify(wind=mph)
    assert c.levels["wind"] == level
    assert c.wind_mph == shown


@pytest.mark.parametrize(
    ("kmh", "level", "shown"),
    [("40.2", L, 24), ("40.3", M, 25), ("56.3", M, 34), ("56.4", H, 35), ("72.4", H, 44), ("72.5", S, 45),
     ("88.5", S, 54), ("88.6", NT, 55)],
)  # fmt: skip
def test_wind_provider_precision(kmh, level, shown):
    c = classify(wind=kmh_to_mph(D(kmh)))
    assert c.levels["wind"] == level
    assert c.wind_mph == shown


@pytest.mark.parametrize(
    ("in_hr", "level", "shown"),
    [("0.094", L, "0.09"), ("0.095", L, "0.09"), ("0.244", M, "0.24"), ("0.245", M, "0.24"),
     ("0.494", H, "0.49"), ("0.495", H, "0.49"), ("1.004", NT, "1.004"), ("1.005", NT, "1.005")],
)  # fmt: skip
def test_rain_exact_values(in_hr, level, shown):
    c = classify(rain=in_hr)
    assert c.levels["rain"] == level
    assert str(c.rain_in_hr) == shown


@pytest.mark.parametrize(
    ("mm", "level", "shown"),
    [("2.5", L, "0.09"), ("2.6", M, "0.10"), ("6.3", M, "0.24"), ("6.4", H, "0.25"), ("12.6", H, "0.49"),
     ("12.7", S, "0.50"), ("25.4", S, "1.00"), ("25.5", NT, "1.003")],
)  # fmt: skip
def test_rain_provider_precision(mm, level, shown):
    c = classify(rain=mm_to_in_hr(D(mm), 0))
    assert c.levels["rain"] == level
    assert str(c.rain_in_hr) == shown


def test_rain_plus_showers_sum_stays_low():
    c = classify(rain=mm_to_in_hr(1.3, 1.2))
    assert c.levels["rain"] == L and str(c.rain_in_hr) == "0.09"


@pytest.mark.parametrize(
    ("in_hr", "level", "shown"),
    [("0.494", L, "0.49"), ("0.495", L, "0.49"), ("0.994", M, "0.99"), ("0.995", M, "0.99"),
     ("1.994", H, "1.99"), ("1.995", H, "1.99"), ("3.004", NT, "3.004"), ("3.005", NT, "3.005")],
)  # fmt: skip
def test_snow_exact_values(in_hr, level, shown):
    c = classify(snow=in_hr)
    assert c.levels["snow"] == level
    assert str(c.snow_in_hr) == shown


@pytest.mark.parametrize(
    ("cm", "level", "shown"),
    [("1.26", L, "0.49"), ("1.27", M, "0.50"), ("2.53", M, "0.99"), ("2.54", H, "1.00"), ("5.07", H, "1.99"),
     ("5.08", S, "2.00"), ("7.62", S, "3.00"), ("7.63", NT, "3.003")],
)  # fmt: skip
def test_snow_provider_precision(cm, level, shown):
    c = classify(snow=cm_to_in_hr(D(cm)))
    assert c.levels["snow"] == level
    assert str(c.snow_in_hr) == shown


# --- Load matrix -----------------------------------------------------------------

R35 = risk.LOAD_RULE_SEVERE
R45 = risk.LOAD_RULE_NO_TRAVEL
NONE = risk.LOAD_RULE_NONE
LOADS = (30_000, 30_001, 40_000, 40_001)
MATRIX = {
    24: (L, L, L, L, NONE, NONE, NONE, NONE),
    25: (M, M, M, M, NONE, NONE, NONE, NONE),
    34: (M, M, M, M, NONE, NONE, NONE, NONE),
    35: (H, H, H, S, NONE, NONE, NONE, R35),
    44: (H, H, H, S, NONE, NONE, NONE, R35),
    45: (S, NT, NT, NT, NONE, R45, R45, R45),
    54: (S, NT, NT, NT, NONE, R45, R45, R45),
    55: (NT, NT, NT, NT, NONE, NONE, NONE, NONE),
}


@pytest.mark.parametrize("wind", sorted(MATRIX))
@pytest.mark.parametrize("col", range(4))
def test_load_matrix(wind, col):
    row = MATRIX[wind]
    after, rule = risk.apply_load_rule(wind, LOADS[col])
    assert (after, rule) == (row[col], row[4 + col])
    c = classify(wind=wind, lb=LOADS[col])
    assert (c.levels["wind"], c.load_rule) == (row[col], row[4 + col])


@pytest.mark.parametrize(
    ("wind", "lb", "level", "rule"),
    [(40, 0, H, NONE), (40, 150_000, S, R35), (50, 0, S, NONE), (50, 150_000, NT, R45), (60, 0, NT, NONE),
     (60, 150_000, NT, NONE), (30, 150_000, M, NONE), (44, 30_001, H, NONE)],
)  # fmt: skip
def test_load_extremes(wind, lb, level, rule):
    assert risk.apply_load_rule(wind, lb) == (level, rule)


def test_load_rules_use_the_exact_wind():
    # 44.99 mph is still "35-44": the 45-54 rule needs the exact value >= 45.
    assert risk.apply_load_rule("44.99", 35_000) == (H, NONE)
    assert risk.apply_load_rule("45.00", 35_000) == (NT, R45)
    assert risk.apply_load_rule("34.99", 45_000) == (M, NONE)
    assert risk.apply_load_rule("54.99", 35_000) == (NT, R45)


def test_load_never_lowers_the_wind_level():
    for mph in range(0, 121):
        for weight in (0, 30_000, 30_001, 40_000, 40_001, 150_000):
            after, _ = risk.apply_load_rule(mph, weight)
            assert risk.SCORE[after] >= risk.SCORE[risk.wind_level(mph)]


def test_load_does_not_touch_rain():
    c = classify(wind=10, rain="0.30", lb=150_000)
    assert c.level == H and c.load_rule == NONE and c.levels["wind"] == L


# --- Checkpoint level and reasons -------------------------------------------------


def test_snow_only():
    c = classify(wind=30, snow="1.20", lb=25_000)
    assert c.level == H and c.score == 2
    assert c.reasons == ["Snow 1.20 in/hr (1.0–2.0 in/hr) → High."]


def test_order_wind_rain_snow():
    c = classify(wind=50, rain="0.60", lb=25_000)
    assert c.level == S
    assert c.reasons == ["Wind 50 mph (45–54 mph) → Severe.", "Rain 0.60 in/hr (0.50–1.00 in/hr) → Severe."]


def test_low_reason():
    c = classify(wind=10, lb=35_000)
    assert c.level == L and c.score == 0 and c.reasons == ["All conditions below risk thresholds."]


@pytest.mark.parametrize(
    ("kwargs", "reason"),
    [
        (dict(wind=38, lb=25_000), "Wind 38 mph (35–44 mph) → High."),
        (dict(wind=38, lb=45_000), "Wind 38 mph (35–44 mph) with 45,000 lb load (over 40,000 lb) → Severe."),
        (
            dict(wind=47, lb=35_000),
            "Wind 47 mph (45–54 mph) with 35,000 lb load (over 30,000 lb) → No Travel.",
        ),
        (dict(wind=58, lb=0), "Wind 58 mph (55 mph or more) → No Travel for any load."),
        (dict(rain="0.30"), "Rain 0.30 in/hr (0.25–0.50 in/hr) → High."),
        (dict(snow="3.20"), "Snow 3.20 in/hr (over 3.0 in/hr) → No Travel."),
        (dict(rain="1.0039"), "Rain 1.003 in/hr (over 1.00 in/hr) → No Travel."),
        (dict(wind=30), "Wind 30 mph (25–34 mph) → Moderate."),
        (dict(rain="0.15"), "Rain 0.15 in/hr (0.10–0.25 in/hr) → Moderate."),
        (dict(snow="0.70"), "Snow 0.70 in/hr (0.5–1.0 in/hr) → Moderate."),
        (dict(rain="0.60"), "Rain 0.60 in/hr (0.50–1.00 in/hr) → Severe."),
        (dict(rain="1.20"), "Rain 1.20 in/hr (over 1.00 in/hr) → No Travel."),
        (dict(snow="2.40"), "Snow 2.40 in/hr (2.0–3.0 in/hr) → Severe."),
        (dict(wind=30, lb=150_000), "Wind 30 mph (25–34 mph) → Moderate."),
        (dict(wind="54.99", lb=0), "Wind 54 mph (45–54 mph) → Severe."),
    ],
)  # fmt: skip
def test_reason_strings(kwargs, reason):
    assert reason in classify(**kwargs).reasons


def test_levels_and_rule_of_a_load_rule_hit():
    c = classify(wind=47, lb=35_000)
    assert c.levels == {"wind_table": S, "wind": NT, "rain": L, "snow": L}
    assert (c.load_rule, c.level, c.score) == (R45, NT, 4)


def test_two_reasons_wind_first_naming_the_load_rule():
    c = classify(wind=40, snow="2.50", lb=45_000)
    assert c.level == S
    assert c.reasons == [
        "Wind 40 mph (35–44 mph) with 45,000 lb load (over 40,000 lb) → Severe.",
        "Snow 2.50 in/hr (2.0–3.0 in/hr) → Severe.",
    ]


def test_three_reasons_in_order():
    c = classify(wind=30, rain="0.15", snow="0.70")
    assert c.level == M
    assert c.reasons == [
        "Wind 30 mph (25–34 mph) → Moderate.",
        "Rain 0.15 in/hr (0.10–0.25 in/hr) → Moderate.",
        "Snow 0.70 in/hr (0.5–1.0 in/hr) → Moderate.",
    ]


def test_only_the_worst_variables_get_a_reason():
    c = classify(wind=30, rain="0.30")
    assert c.reasons == ["Rain 0.30 in/hr (0.25–0.50 in/hr) → High."]


def test_wind_shown_is_truncated_and_gust_is_display_only():
    c = risk.classify_checkpoint("34.99", 0, 0, 0, gust_mph="65.99")
    assert c.levels["wind"] == M and c.wind_mph == 34 and c.gust_mph == 65
    assert risk.classify_checkpoint(10, 0, 0, 0).gust_mph is None


def test_extra_decimals_only_at_the_strict_bound():
    assert str(classify(rain="1.00049").rain_in_hr) == "1.0004"
    assert str(classify(rain="1.00000").rain_in_hr) == "1.00"
    assert str(classify(snow="3.0039").snow_in_hr) == "3.003"
    assert str(classify(wind="24.98").wind_mph) == "24"


def test_final_score_matches_classify():
    for wind in ("0", "25", "36", "46", "60"):
        for rain in ("0", "0.30", "1.01"):
            for lb in (0, 35_000, 45_000):
                assert risk.final_score(wind, rain, "0.7", lb) == classify(wind, rain, "0.7", lb).score


# --- the shared cases (also read by the frontend suite) -----------------------------------


def _shared_rows():
    return json.loads(SHARED.read_text(encoding="utf-8"))["cases"]


def test_shared_cases_file_is_substantial():
    rows = _shared_rows()
    assert len(rows) >= 140
    assert {r["level"] for r in rows} == set(risk.LEVELS)
    assert {r["load_rule"] for r in rows} == {NONE, R35, R45}


@pytest.mark.parametrize("row", _shared_rows(), ids=lambda r: r["id"])
def test_shared_cases(row):
    c = risk.classify_checkpoint(row["wind_mph"], row["rain_in_hr"], row["snow_in_hr"], row["weight_lb"])
    assert (c.level, c.load_rule) == (row["level"], row["load_rule"])
