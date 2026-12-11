"""Structured explanations: the decider of a checkpoint, the code + params twins of every text, the score
breakdown of a route. The English text stays; these fields let the front end write it in any language."""

from __future__ import annotations

import pytest

from planner.domain import risk
from planner.domain.recommend import (
    RouteMetrics,
    metrics_from_summary,
    recommend,
    score_breakdown,
    summarize_levels,
)
from planner.domain.risk import LEVELS, classify_checkpoint

L, M, H, S, NT = LEVELS


def classify(wind=0, rain=0, snow=0, weight=35000):
    return classify_checkpoint(wind, rain, snow, weight)


# --- decider ---------------------------------------------------------------------------------------


def test_calm_checkpoint_has_no_decider():
    c = classify()
    assert c.decider is None
    assert c.reasons_data == [{"code": "all_clear", "params": {}}]


def test_wind_band_decider():
    c = classify(wind=40, weight=20000)
    assert c.level == H
    assert c.decider == {
        "variable": "wind",
        "value": 40,
        "unit": "mph",
        "level": H,
        "threshold": 35,
        "strict": False,
        "band": {"level": H, "min": 35, "max": 45},
        "load_rule": "none",
        "load": None,
    }
    assert c.reasons_data == [
        {"code": "wind_band", "params": {"value": 40, "from": 35, "to": 44, "level": H}}
    ]


def test_wind_load_rule_decider_names_the_weight_threshold():
    c = classify(wind=46, weight=35000)
    assert c.level == NT
    assert c.decider["variable"] == "wind" and c.decider["level"] == NT
    assert c.decider["band"] == {"level": S, "min": 45, "max": 55}
    assert c.decider["threshold"] == 45
    assert c.decider["load_rule"] == "no_travel_wind_45_54_over_30000_lb"
    assert c.decider["load"] == {"weight_lb": 35000, "over_lb": 30000}
    assert c.reasons_data == [
        {
            "code": "wind_load_rule",
            "params": {"value": 46, "from": 45, "to": 54, "weight_lb": 35000, "over_lb": 30000, "level": NT},
        }
    ]


def test_severe_load_rule():
    c = classify(wind=40, weight=45000)
    assert c.level == S and c.decider["load"] == {"weight_lb": 45000, "over_lb": 40000}
    assert c.reasons_data[0]["code"] == "wind_load_rule"


def test_wind_55_is_no_travel_for_any_load():
    c = classify(wind=60, weight=0)
    assert c.decider["band"] == {"level": NT, "min": 55, "max": None}
    assert c.decider["load_rule"] == "none" and c.decider["load"] is None
    assert c.reasons_data == [{"code": "wind_no_travel_any_load", "params": {"value": 60}}]


def test_rain_band_and_strict_no_travel():
    c = classify(rain="0.30")
    assert c.level == H and c.decider["variable"] == "rain" and c.decider["unit"] == "in/hr"
    assert c.decider["band"] == {"level": H, "min": 0.25, "max": 0.5}
    assert c.reasons_data == [
        {
            "code": "precip_band",
            "params": {"variable": "rain", "value": 0.3, "from": 0.25, "to": 0.5, "level": H},
        }
    ]
    heavy = classify(rain="1.20")
    assert heavy.level == NT
    assert heavy.decider["threshold"] == 1.0 and heavy.decider["strict"] is True
    assert heavy.reasons_data == [
        {"code": "precip_no_travel", "params": {"variable": "rain", "value": 1.2, "over": 1.0}}
    ]


def test_snow_no_travel_threshold_is_three():
    c = classify(snow="3.50")
    assert c.decider["variable"] == "snow" and c.decider["threshold"] == 3.0 and c.decider["strict"] is True
    assert c.reasons_data[0]["params"]["over"] == 3.0


def test_tie_keeps_every_reason_and_picks_wind_first():
    c = classify(wind=40, rain="0.30", weight=20000)  # wind High and rain High
    assert [r["code"] for r in c.reasons_data] == ["wind_band", "precip_band"]
    assert len(c.reasons) == len(c.reasons_data) == 2
    assert c.decider["variable"] == "wind"


@pytest.mark.parametrize("wind", [0, 24, 25, 34, 35, 44, 45, 54, 55, 90])
@pytest.mark.parametrize("weight", [0, 30000, 30001, 40000, 40001])
def test_decider_agrees_with_the_level(wind, weight):
    c = classify(wind=wind, weight=weight)
    if c.score == 0:
        assert c.decider is None
    else:
        assert c.decider["level"] == c.level
        assert c.decider["value"] == wind
        assert len(c.reasons) == len(c.reasons_data)


def test_display_ranges_match_the_english_text():
    """The numeric `from`/`to` of a reason are the very numbers printed in its sentence."""
    for table, nums in (
        (risk._WIND_RANGES, risk._WIND_RANGE_NUMS),
        (risk._RAIN_RANGES, risk._RAIN_RANGE_NUMS),
        (risk._SNOW_RANGES, risk._SNOW_RANGE_NUMS),
    ):
        for level, text in table.items():
            low, high = nums[level]
            assert text.startswith(f"{low}–{high}"), (level, text)


# --- score breakdown --------------------------------------------------------------------------------


def test_breakdown_lists_every_level_with_weight_and_points():
    summary = summarize_levels([L, S, NT, L], [12.5, 25, 17.5, 5], 60)
    b = score_breakdown(summary, 60.0)
    assert [row["level"] for row in b["levels"]] == list(LEVELS)
    assert [row["weight"] for row in b["levels"]] == [0, 1, 2, 3, 4]
    by = {row["level"]: row for row in b["levels"]}
    assert by[S] == {"level": S, "weight": 3, "miles": 25.0, "points": 75.0}
    assert by[NT]["points"] == 70.0
    assert b["points_total"] == 145.0
    assert b["distance_mi"] == 60.0
    assert b["avg_risk"] == summary.avg_risk == 2.42


def test_breakdown_sums_row_by_row():
    summary = summarize_levels([L, M, H, S, NT], [3.33, 7.77, 11.11, 22.22, 5.55], 49.98)
    b = score_breakdown(summary, 49.98)
    assert b["points_total"] == pytest.approx(sum(row["points"] for row in b["levels"]), abs=1e-9)
    for row in b["levels"]:
        assert row["points"] == pytest.approx(row["miles"] * row["weight"], abs=1e-9)
    assert abs(b["points_total"] / b["distance_mi"] - b["avg_risk"]) <= 0.011


# --- recommendation reason data ------------------------------------------------------------------------


def route(rid, nt=0.0, sev=0.0, high=0.0, avg=0.3, minutes=420, dist=500.0):
    return RouteMetrics(rid, nt, sev, high, avg, minutes * 60, dist)


def test_reason_data_when_a_route_avoids_no_travel():
    rec = recommend(
        [route("A", 25.0, minutes=460), route("B", 0.0, 300.0, minutes=480), route("C", 12.5, minutes=490)]
    )
    assert rec.reason_code == "fewest_no_travel_miles"
    assert rec.reason_data == {
        "code": "fewest_no_travel_miles",
        "params": {
            "winner": "B",
            "metric": "no_travel_mi",
            "unit": "mi",
            "equal_on": [],
            "winner_value": 0.0,
            "others": [{"route_id": "C", "value": 12.5}, {"route_id": "A", "value": 25.0}],
            "avoids_no_travel": True,
            "slower_min": 20,
            "tie_routes": [],
        },
    }


def test_reason_data_lists_what_was_equal():
    rec = recommend([route("A", 0, 0, 35.0, minutes=420), route("B", 0, 0, 10.0, minutes=435)])
    p = rec.reason_data["params"]
    assert rec.reason_data["code"] == "fewest_high_miles"
    assert p["equal_on"] == ["no_travel_mi", "severe_mi"]
    assert (p["metric"], p["winner"], p["winner_value"]) == ("high_mi", "B", 10.0)
    assert p["others"] == [{"route_id": "A", "value": 35.0}]
    assert p["slower_min"] == 15


def test_reason_data_for_time_uses_minutes():
    rec = recommend([route("A", minutes=460), route("B", minutes=450)])
    p = rec.reason_data["params"]
    assert (p["metric"], p["unit"], p["winner_value"]) == ("duration", "min", 450)
    assert p["others"] == [{"route_id": "A", "value": 460}]
    assert p["slower_min"] is None


def test_reason_data_for_average_risk_and_distance():
    rec = recommend([route("A", avg=0.5), route("B", avg=0.3)])
    assert rec.reason_data["params"]["metric"] == "avg_risk"
    assert rec.reason_data["params"]["unit"] == "score"
    rec = recommend([route("A", dist=500.0), route("B", dist=480.0)])
    assert rec.reason_data["params"]["metric"] == "distance_mi" and rec.reason_data["params"]["unit"] == "mi"


def test_reason_data_for_one_route_and_a_tie():
    only = recommend([route("A")])
    assert only.reason_data == {
        "code": "only_route",
        "params": {
            "winner": "A",
            "metric": None,
            "unit": None,
            "equal_on": [],
            "winner_value": None,
            "others": [],
            "avoids_no_travel": True,
            "slower_min": None,
            "tie_routes": [],
        },
    }
    tie = recommend([route("A"), route("B"), route("C")])
    assert tie.reason_data["code"] == "tie"
    assert tie.reason_data["params"]["winner"] == "A"
    assert tie.reason_data["params"]["tie_routes"] == ["A", "B", "C"]
    assert tie.reason_data["params"]["metric"] is None


def test_reason_data_when_every_route_has_no_travel():
    rec = recommend([route("A", 30.0), route("B", 12.5, minutes=430), route("C", 50.0)])
    p = rec.reason_data["params"]
    assert p["avoids_no_travel"] is False and p["winner_value"] == 12.5


def test_warning_params():
    rec = recommend([route("A", 0, 300.0)])
    assert [(w.code, w.params) for w in rec.warnings] == [("severe_on_recommended", {"severe_mi": 300.0})]
    rec = recommend([route("A", 30.0), route("B", 12.5, minutes=430)])
    assert [(w.code, w.params) for w in rec.warnings] == [("no_safe_route", {})]


def test_metrics_helper_still_importable():
    assert metrics_from_summary  # the plan service builds metrics from summaries


def test_reason_data_does_not_depend_on_the_input_order():
    import itertools

    routes = [
        route("A", 25.0, minutes=460),
        route("B", 0.0, 300.0, minutes=480),
        route("C", 12.5, minutes=490),
    ]
    datas = {repr(recommend(list(p)).reason_data) for p in itertools.permutations(routes)}
    assert len(datas) == 1
