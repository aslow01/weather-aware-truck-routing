"""Route summary and recommendation."""

import itertools

import pytest

from planner.domain.models import Checkpoint, CheckpointWeather, SamplePoint
from planner.domain.recommend import (
    NO_SAFE_ROUTE_MESSAGE,
    RouteMetrics,
    format_duration,
    metrics_from_summary,
    recommend,
    summarize_levels,
    summarize_route,
)
from planner.domain.risk import LEVELS, SCORE

L, M, H, S, NT = LEVELS


def hm(h, m=0):
    return (h * 60 + m) * 60


def route(rid, nt=0.0, sev=0.0, high=0.0, avg=0.3, secs=None, dist=500.0, has_nt=None):
    return RouteMetrics(rid, nt, sev, high, avg, hm(7) if secs is None else secs, dist, has_nt)


# --- 2.8 Summary ---------------------------------------------------------------------------------


def test_summary_of_a_60_mile_route():
    s = summarize_levels([L, S, NT, L], [12.5, 25, 17.5, 5], 60)
    assert s.miles_by_level == {L: 17.5, M: 0.0, H: 0.0, S: 25.0, NT: 17.5}
    assert s.avg_risk == 2.42  # 145 / 60 = 2.4167
    assert s.max_level == NT and s.checkpoint_count == 4 and s.has_no_travel is True


def test_average_is_mile_weighted():
    s = summarize_levels([H, L, L, H], [12.5, 25, 17.5, 5], 60)
    assert s.avg_risk == 0.58  # a simple mean would be 1.00


def test_half_up_average():
    levels = [H] + [L] * 15
    rep = [5.0] + [5.0] * 14 + [5.0]
    assert sum(rep) == 80
    assert summarize_levels(levels, rep, 80).avg_risk == 0.13  # 10 / 80 = 0.125


def test_no_travel_is_not_counted_as_severe():
    s = summarize_levels([S, NT], [25.0, 17.5], 42.5)
    assert s.miles_by_level[S] == 25.0 and s.miles_by_level[NT] == 17.5


def test_sums_and_rounding_properties():
    levels = [L, M, H, S, NT, L, M, H, S, L, L, NT]
    rep = [0.25, 12.5, 25, 25, 0.25, 12.5, 25, 3.75, 25, 25, 12.5, 7.25]
    total = sum(rep)
    s = summarize_levels(levels, rep, total)
    for level in LEVELS:
        exact = sum(r for lv, r in zip(levels, rep, strict=True) if lv == level)
        assert abs(s.miles_by_level[level] - exact) <= 0.05 + 1e-9
        if exact > 0:
            assert s.miles_by_level[level] >= 0.3
    assert abs(sum(s.miles_by_level.values()) - total) <= 0.2


def test_checkpoint_count_and_summary_from_checkpoints():
    def cp(i, level, rep):
        point = SamplePoint(i, 0, 0, i * 25.0, rep, 0.0, 0, 0)
        weather = CheckpointWeather(0, 0, None, 0, 0, False)  # type: ignore[arg-type]
        return Checkpoint(point, weather, {}, "none", level, SCORE[level], [])

    cps = [cp(0, L, 12.5), cp(1, H, 25.0), cp(2, L, 12.5)]
    s = summarize_route(cps, 50.0)
    assert s.checkpoint_count == 3 and s.avg_risk == 1.0 and s.max_level == H


def test_summary_rejects_empty_input():
    with pytest.raises(ValueError):
        summarize_levels([], [], 10)


# --- Duration format ----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("minutes", "text"),
    [
        (0, "0 min"),
        (25, "25 min"),
        (60, "1 h 00 min"),
        (65, "1 h 05 min"),
        (460, "7 h 40 min"),
        (120, "2 h 00 min"),
    ],
)
def test_format_duration(minutes, text):
    assert format_duration(minutes) == text


# --- 2.9 Recommendation: the numbered cases -----------------------------------------------------------

SLOWER = "It is {} slower than Route A, the fastest route."


def test_no_travel_decides_first():
    a = route("A", 25.0, 0, 0, 0.40, hm(7, 40), 520.4)
    b = route("B", 0.0, 300.0, 0, 1.80, hm(8), 530.0)
    c = route("C", 12.5, 0, 0, 0.30, hm(8, 10), 500.0)
    rec = recommend([a, b, c])
    assert rec.route_id == "B" and rec.ranking == ("B", "C", "A")
    assert rec.reason_code == "fewest_no_travel_miles"
    assert rec.reason == (
        "Route B avoids No Travel conditions (Route C: 12.5 mi, Route A: 25.0 mi). "
        "It is 20 min slower than Route A, the fastest route."
    )
    assert rec.avoids_no_travel is True
    assert [w.code for w in rec.warnings] == ["severe_on_recommended"]
    assert rec.warnings[0].message == (
        "The recommended route still has 300.0 Severe miles. Check its checkpoints before you leave."
    )


def test_one_no_travel_mile_loses_to_300_severe_miles():
    rec = recommend([route("A", 1.0), route("B", 0.0, 300.0, secs=hm(8))])
    assert rec.route_id == "B"


def test_two_comparison_routes_in_the_prefix():
    a = route("A", 0, 50.0, 0, 0.90, hm(7, 40))
    b = route("B", 0, 0.0, 40.0, 0.50, hm(7, 50))
    c = route("C", 0, 25.0, 0, 0.60, hm(8))
    rec = recommend([a, b, c])
    assert rec.ranking == ("B", "C", "A") and rec.reason_code == "fewest_severe_miles"
    assert rec.reason == (
        "Same No Travel miles as Routes C and A; Route B has fewer Severe miles "
        "(0.0 vs 25.0 on Route C and 50.0 on Route A). It is 10 min slower than Route A, the fastest route."
    )


def test_high_miles():
    rec = recommend([route("A", 0, 25.0, 35.0, 0.9, hm(7, 40)), route("B", 0, 25.0, 10.0, 0.8, hm(7, 50))])
    assert rec.route_id == "B" and rec.reason_code == "fewest_high_miles"
    assert rec.reason == (
        "Same No Travel and Severe miles as Route A; Route B has fewer High miles (10.0 vs 35.0 on Route A). "
        "It is 10 min slower than Route A, the fastest route."
    )
    assert [w.code for w in rec.warnings] == ["severe_on_recommended"]


def test_average_risk():
    rec = recommend([route("A", avg=0.48, secs=hm(7, 40)), route("B", avg=0.21, secs=hm(7, 50))])
    assert rec.reason_code == "lowest_avg_risk"
    assert rec.reason == (
        "Same No Travel, Severe and High miles as Route A; Route B has a lower average risk "
        "(0.21 vs 0.48 on Route A). It is 10 min slower than Route A, the fastest route."
    )


def test_time_decides_and_the_winner_a_has_no_time_clause():
    rec = recommend([route("A", avg=0.21, secs=27_600), route("B", avg=0.21, secs=29_100)])
    assert rec.route_id == "A" and rec.reason_code == "shortest_time"
    assert rec.reason == (
        "Same weather risk as Route B; Route A has a shorter travel time "
        "(7 h 40 min vs 8 h 05 min on Route B)."
    )


def test_distance_decides_when_whole_minutes_are_equal():
    a = route("A", avg=0.21, secs=27_610, dist=515.0)
    b = route("B", avg=0.21, secs=27_620, dist=512.3)
    rec = recommend([a, b])
    assert rec.route_id == "B" and rec.reason_code == "shortest_distance"
    assert rec.reason == (
        "Same weather risk and travel time as Route A; Route B is shorter (512.3 vs 515.0 mi on Route A)."
    )


def test_three_way_tie_lists_a_first():
    rec = recommend([route("C"), route("A"), route("B")])
    assert rec.route_id == "A" and rec.reason_code == "tie" and rec.ranking == ("A", "B", "C")
    assert rec.reason == "Routes A, B and C are equal on risk, time and distance; Route A is listed first."


def test_two_way_tie_names_only_the_tied_routes():
    rec = recommend([route("A", high=5.0), route("B"), route("C")])
    assert rec.route_id == "B" and rec.reason_code == "tie"
    assert rec.reason.startswith(
        "Routes B and C are equal on risk, time and distance; Route B is listed first."
    )


def test_one_route():
    rec = recommend([route("A")])
    assert (rec.route_id, rec.reason_code, rec.reason) == ("A", "only_route", "Only one route was found.")
    assert rec.ranking == ("A",) and rec.warnings == ()


def test_every_route_has_no_travel():
    a = route("A", 30.0, secs=hm(7, 40))
    b = route("B", 12.5, secs=hm(8))
    c = route("C", 50.0, secs=hm(8, 20))
    rec = recommend([a, b, c])
    assert rec.route_id == "B" and rec.avoids_no_travel is False
    assert rec.reason == (
        "Every route has No Travel miles; Route B has the fewest "
        "(12.5 vs 30.0 on Route A and 50.0 on Route C). "
        "It is 20 min slower than Route A, the fastest route."
    )
    assert [(w.code, w.message) for w in rec.warnings] == [("no_safe_route", NO_SAFE_ROUTE_MESSAGE)]


def test_no_safe_route_message_avoids_the_word_safe_in_its_body():
    assert "safe" not in NO_SAFE_ROUTE_MESSAGE.lower()


def test_displayed_precision_decides_not_the_raw_value():
    a = route("A", 0, 100.04, 50.0, secs=hm(7))
    b = route("B", 0, 100.0, 10.0, secs=hm(8))
    rec = recommend([a, b])
    assert rec.route_id == "B" and rec.reason_code == "fewest_high_miles"


def test_half_up_on_the_severe_key():
    rec = recommend([route("A", 0, 100.05), route("B", 0, 100.0, secs=hm(8))])
    assert rec.route_id == "B" and rec.reason_code == "fewest_severe_miles"


def test_average_risk_is_compared_at_two_decimals():
    rec = recommend([route("A", avg=0.214, secs=hm(7)), route("B", avg=0.205, secs=hm(6))])
    assert rec.route_id == "B" and rec.reason_code == "shortest_time"


def test_minutes_are_rounded_half_up_before_comparing():
    rec = recommend([route("A", secs=27_629), route("B", secs=27_631)])
    assert rec.route_id == "A" and rec.reason_code == "shortest_time"  # 460 vs 461
    rec = recommend([route("A", secs=27_630, dist=500.0), route("B", secs=27_659, dist=490.0)])
    assert rec.route_id == "B" and rec.reason_code == "shortest_distance"  # 461 vs 461


def test_input_order_never_matters():
    routes = [
        route("A", 25.0, 0, 0, 0.40, hm(7, 40), 520.4),
        route("B", 0.0, 300.0, 0, 1.80, hm(8), 530.0),
        route("C", 12.5, 0, 0, 0.30, hm(8, 10), 500.0),
    ]
    results = {recommend(list(p)) for p in itertools.permutations(routes)}
    assert len(results) == 1


def test_routes_lost_on_an_earlier_key_are_not_named():
    rec = recommend([route("A", 0, 0, 10.0), route("B", 0, 0, 35.0), route("C", 25.0)])
    assert rec.route_id == "A" and rec.reason_code == "fewest_high_miles"
    assert (
        rec.reason == "Same No Travel and Severe miles as Route B; "
        "Route A has fewer High miles (10.0 vs 35.0 on Route B)."
    )


def test_names_only_the_routes_it_tied_with():
    a = route("A", 0, 50.0, secs=hm(7, 40))
    b = route("B", 0, 0, 0, 0.2, hm(7, 50))
    c = route("C", 0, 0, 0, 0.2, hm(8))
    rec = recommend([a, b, c])
    assert rec.route_id == "B" and rec.reason_code == "shortest_time"
    assert rec.reason == (
        "Same weather risk as Route C; Route B has a shorter travel time "
        "(7 h 50 min vs 8 h 00 min on Route C). "
        "It is 10 min slower than Route A, the fastest route."
    )


def test_lexicographic_even_when_much_slower():
    rec = recommend([route("A", 0, 25.0, secs=hm(7, 40)), route("B", 0, 0, secs=hm(9, 40))])
    assert rec.route_id == "B"
    assert rec.reason.endswith("It is 2 h 00 min slower than Route A, the fastest route.")


def test_ranks_match_the_ranking():
    rec = recommend([route("A", 5.0), route("B"), route("C", 2.0)])
    assert [rec.rank_of(r) for r in rec.ranking] == [1, 2, 3]
    assert rec.ranking[0] == rec.route_id


def test_severe_warning_text():
    rec = recommend([route("A", 0, 25.0)])
    assert rec.warnings[0].message == (
        "The recommended route still has 25.0 Severe miles. Check its checkpoints before you leave."
    )


def test_time_cost_clause_present_or_absent():
    slower = recommend([route("A", avg=0.5, secs=hm(7)), route("B", avg=0.1, secs=hm(7, 25))])
    assert slower.reason.endswith(SLOWER.format("25 min"))
    assert SLOWER.format("1 h 05 min") == "It is 1 h 05 min slower than Route A, the fastest route."
    winner_a = recommend([route("A", avg=0.1, secs=hm(7)), route("B", avg=0.5, secs=hm(7, 25))])
    assert "slower" not in winner_a.reason
    equal_minutes = recommend([route("A", avg=0.5, secs=hm(7)), route("B", avg=0.1, secs=hm(7) + 20)])
    assert "slower" not in equal_minutes.reason  # 420 min vs 420 min: Delta = 0


# --- The worked scenarios S1..S4 of 2.9 ----------------------------------------------------------------


def scenario(rows):
    """rows: id -> (distance, minutes, low, mod, high, severe, no_travel, avg)."""
    out = []
    for rid, (dist, minutes, _low, _mod, high, sev, nt, avg) in rows.items():
        out.append(RouteMetrics(rid, nt, sev, high, avg, minutes * 60, dist))
    return recommend(out)


# id -> (distance, minutes, low, mod, high, severe, no_travel, avg), straight from the table of 2.9.
S1 = {
    "A": (520.0, 515, 395.0, 50.0, 25.0, 25.0, 25.0, 0.53),
    "B": (545.0, 540, 420.0, 50.0, 25.0, 50.0, 0.0, 0.46),
    "C": (610.0, 600, 535.0, 25.0, 25.0, 0.0, 25.0, 0.29),
}
S2 = {
    "A": (400.0, 370, 315.0, 50.0, 35.0, 0.0, 0.0, 0.30),
    "B": (410.0, 385, 350.0, 50.0, 10.0, 0.0, 0.0, 0.17),
    "C": (405.0, 400, 380.0, 0.0, 0.0, 25.0, 0.0, 0.19),
}
S3 = {
    "A": (480.0, 445, 405.0, 50.0, 25.0, 0.0, 0.0, 0.21),
    "B": (500.0, 465, 400.0, 100.0, 0.0, 0.0, 0.0, 0.20),
    "C": (515.0, 515, 412.5, 102.5, 0.0, 0.0, 0.0, 0.20),
}
S4 = {
    "A": (300.0, 280, 187.5, 50.0, 25.0, 0.0, 37.5, 0.83),
    "B": (310.0, 290, 222.5, 25.0, 0.0, 50.0, 12.5, 0.73),
    "C": (330.0, 315, 267.5, 0.0, 25.0, 25.0, 12.5, 0.53),
}


def test_scenario_s1():
    rec = scenario(S1)
    assert rec.ranking == ("B", "C", "A")
    assert rec.reason == (
        "Route B avoids No Travel conditions (Route C: 25.0 mi, Route A: 25.0 mi). "
        "It is 25 min slower than Route A, the fastest route."
    )
    assert [w.code for w in rec.warnings] == ["severe_on_recommended"]
    assert rec.warnings[0].message.startswith("The recommended route still has 50.0 Severe miles.")


def test_scenario_s2():
    rec = scenario(S2)
    assert rec.ranking == ("B", "A", "C") and not rec.warnings
    assert rec.reason == (
        "Same No Travel and Severe miles as Route A; Route B has fewer High miles (10.0 vs 35.0 on Route A). "
        "It is 15 min slower than Route A, the fastest route."
    )


def test_scenario_s3():
    rec = scenario(S3)
    assert rec.ranking == ("B", "C", "A") and not rec.warnings
    assert rec.reason == (
        "Same weather risk as Route C; Route B has a shorter travel time "
        "(7 h 45 min vs 8 h 35 min on Route C). "
        "It is 20 min slower than Route A, the fastest route."
    )


def test_scenario_s4():
    rec = scenario(S4)
    assert rec.ranking == ("C", "B", "A") and rec.avoids_no_travel is False
    assert rec.reason == (
        "Same No Travel miles as Route B; Route C has fewer Severe miles (25.0 vs 50.0 on Route B). "
        "It is 35 min slower than Route A, the fastest route."
    )
    assert [w.code for w in rec.warnings] == ["no_safe_route"]


def test_metrics_from_summary():
    s = summarize_levels([L, S, NT, L], [12.5, 25, 17.5, 5], 60)
    m = metrics_from_summary("A", s, 3600, 60.0)
    assert (m.no_travel_mi, m.severe_mi, m.high_mi, m.avg_risk, m.has_no_travel) == (
        17.5,
        25.0,
        0.0,
        2.42,
        True,
    )
