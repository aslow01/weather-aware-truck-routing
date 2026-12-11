"""Route summary, ranking and the recommendation with its explanation.

Keys are compared at *displayed* precision, so the reason text always matches what is on screen.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from decimal import Decimal

from .models import Checkpoint, RouteSummary
from .risk import LEVELS, SCORE
from .units import rhu

NO_SAFE_ROUTE_MESSAGE = (
    "No route avoids No Travel conditions at this departure time. "
    "Consider a later departure; the forecast slider shows the next 48 hours."
)


# --- 2.8 Route summary -------------------------------------------------------------------------------


def _exact(value: float) -> Decimal:
    """A float sum as Decimal without binary noise (sums of a few hundred 0.05-mile steps)."""
    return Decimal(str(round(value, 9)))


def summarize_levels(levels: Sequence[str], represented: Sequence[float], distance_mi: float) -> RouteSummary:
    """Miles per level (each rounded separately to 0.1), mile-weighted average risk (0.01), max level."""
    if len(levels) != len(represented) or not levels:
        raise ValueError("levels and represented miles must be non-empty and of equal length")
    miles = dict.fromkeys(LEVELS, 0.0)
    weighted = 0.0
    for level, rep in zip(levels, represented, strict=True):
        miles[level] += rep
        weighted += SCORE[level] * rep
    return RouteSummary(
        miles_by_level={k: float(rhu(_exact(v), "0.1")) for k, v in miles.items()},
        avg_risk=float(rhu(_exact(weighted / distance_mi), "0.01")),
        max_level=max(levels, key=SCORE.__getitem__),
        checkpoint_count=len(levels),
        has_no_travel="no_travel" in levels,
    )


def summarize_route(checkpoints: Sequence[Checkpoint], distance_mi: float) -> RouteSummary:
    return summarize_levels(
        [c.level for c in checkpoints], [c.point.represented_mi for c in checkpoints], distance_mi
    )


def score_breakdown(summary: RouteSummary, distance_mi: float) -> dict:
    """How the average risk is made: miles at each level x its weight (0..4) = points, over the distance.

    Rows use the miles shown on the route card, so every row is plain arithmetic. `avg_risk` is the number the
    recommendation uses (computed from the unrounded miles): `points_total / distance_mi` can differ from it
    by 0.01 at most, from the rounding of the miles.
    """
    rows = []
    total = Decimal(0)
    for level in LEVELS:
        miles = _exact(summary.miles_by_level[level])
        points = miles * SCORE[level]
        total += points
        rows.append(
            {
                "level": level,
                "weight": SCORE[level],
                "miles": float(miles),
                "points": float(rhu(points, "0.1")),
            }
        )
    return {
        "levels": rows,
        "points_total": float(rhu(total, "0.1")),
        "distance_mi": float(rhu(distance_mi, "0.1")),
        "avg_risk": summary.avg_risk,
    }


# --- 2.9 Recommendation --------------------------------------------------------------------------------


@dataclass(frozen=True)
class RouteMetrics:
    """What the ranking needs from a route. Values may be unrounded; keys round them as displayed."""

    route_id: str
    no_travel_mi: float
    severe_mi: float
    high_mi: float
    avg_risk: float
    duration_s: float  # driving plus stops
    distance_mi: float
    has_no_travel: bool | None = None  # exact; defaults to "No Travel miles shown above 0.0"


def metrics_from_summary(
    route_id: str, summary: RouteSummary, duration_s: float, distance_mi: float
) -> RouteMetrics:
    miles = summary.miles_by_level
    return RouteMetrics(
        route_id=route_id,
        no_travel_mi=miles["no_travel"],
        severe_mi=miles["severe"],
        high_mi=miles["high"],
        avg_risk=summary.avg_risk,
        duration_s=duration_s,
        distance_mi=distance_mi,
        has_no_travel=summary.has_no_travel,
    )


@dataclass(frozen=True)
class RiskWarning:
    code: str  # "no_safe_route" | "severe_on_recommended"
    message: str
    params: dict = field(
        default_factory=dict, compare=False, hash=False
    )  # numbers the message prints, for translation


@dataclass(frozen=True)
class Recommendation:
    route_id: str
    reason_code: str
    reason: str
    avoids_no_travel: bool
    ranking: tuple[str, ...]
    warnings: tuple[RiskWarning, ...]
    reason_data: dict = field(
        default_factory=dict, compare=False, hash=False
    )  # {code, params}: the reason as data, for translation

    def rank_of(self, route_id: str) -> int:
        """1-based position of a route in the ranking."""
        return self.ranking.index(route_id) + 1


def _minutes(duration_s: float) -> int:
    return int(rhu(Decimal(str(duration_s)) / Decimal(60), 1))


def format_duration(minutes: int) -> str:
    """``25 min``, ``1 h 05 min``, ``7 h 40 min``."""
    if minutes < 60:
        return f"{minutes} min"
    return f"{minutes // 60} h {minutes % 60:02d} min"


def _key(m: RouteMetrics) -> tuple:
    return (
        rhu(m.no_travel_mi, "0.1"),
        rhu(m.severe_mi, "0.1"),
        rhu(m.high_mi, "0.1"),
        rhu(m.avg_risk, "0.01"),
        _minutes(m.duration_s),
        rhu(m.distance_mi, "0.1"),
        m.route_id,
    )


_REASON_CODES = (
    "fewest_no_travel_miles",
    "fewest_severe_miles",
    "fewest_high_miles",
    "lowest_avg_risk",
    "shortest_time",
    "shortest_distance",
)
_METRICS = ("no_travel_mi", "severe_mi", "high_mi", "avg_risk", "duration", "distance_mi")
_METRIC_UNITS = ("mi", "mi", "mi", "score", "min", "mi")
_EQUAL_PREFIX = (
    "",
    "No Travel miles",
    "No Travel and Severe miles",
    "No Travel, Severe and High miles",
    "weather risk",
    "weather risk and travel time",
)
_VERDICT = (
    "",
    "has fewer Severe miles",
    "has fewer High miles",
    "has a lower average risk",
    "has a shorter travel time",
    "is shorter",
)


def _shown(k: int, key: tuple) -> str:
    """How key ``k`` is written in a reason."""
    if k == 4:
        return format_duration(key[4])
    return str(key[k])


def _value(k: int, key: tuple) -> float | int:
    """A key component as a JSON number at its displayed precision (minutes are whole numbers)."""
    return int(key[k]) if k == 4 else float(key[k])


def _reason_data(
    code: str,
    winner: RouteMetrics,
    *,
    decided: int | None = None,
    others: Sequence[RouteMetrics] = (),
    slower_min: int | None = None,
    tie_routes: Sequence[str] = (),
    avoids: bool,
) -> dict:
    """The recommendation reason as code + params: the deciding metric and what every route scored on it."""
    params: dict = {
        "winner": winner.route_id,
        "metric": None,
        "unit": None,
        "equal_on": [],
        "winner_value": None,
        "others": [],
        "avoids_no_travel": avoids,
        "slower_min": slower_min,
        "tie_routes": list(tie_routes),
    }
    if decided is not None:
        params["metric"] = _METRICS[decided]
        params["unit"] = _METRIC_UNITS[decided]
        params["equal_on"] = list(_METRICS[:decided])
        params["winner_value"] = _value(decided, _key(winner))
        params["others"] = [{"route_id": o.route_id, "value": _value(decided, _key(o))} for o in others]
    elif tie_routes:
        params["equal_on"] = list(_METRICS)  # equal on every metric
    return {"code": code, "params": params}


def _routes_phrase(ids: Sequence[str]) -> str:
    return f"Route {ids[0]}" if len(ids) == 1 else f"Routes {ids[0]} and {ids[1]}"


def _comparison(k: int, winner: RouteMetrics, others: Sequence[RouteMetrics]) -> str:
    """``(w vs x on Route X and y on Route Y)``; the distance key carries its unit once."""
    wk = _key(winner)
    parts = [f"{_shown(k, wk)} vs {_shown(k, _key(others[0]))}"]
    if k == 5:
        parts[0] += " mi"
    text = f"{parts[0]} on Route {others[0].route_id}"
    if len(others) > 1:
        text += f" and {_shown(k, _key(others[1]))} on Route {others[1].route_id}"
    return f"({text})"


def _no_travel_reason(winner: RouteMetrics, others: Sequence[RouteMetrics]) -> str:
    w = _key(winner)[0]
    if w == 0:
        listed = ", ".join(f"Route {o.route_id}: {_key(o)[0]} mi" for o in others)
        return f"Route {winner.route_id} avoids No Travel conditions ({listed})."
    return (
        f"Every route has No Travel miles; Route {winner.route_id} has the fewest "
        f"{_comparison(0, winner, others)}."
    )


def _has_no_travel(m: RouteMetrics) -> bool:
    return m.has_no_travel if m.has_no_travel is not None else _key(m)[0] > 0


def recommend(routes: Iterable[RouteMetrics]) -> Recommendation:
    """Lexicographic ranking: No Travel miles, Severe, High, average risk, time, distance, id."""
    items = sorted(routes, key=_key)
    if not items:
        raise ValueError("at least one route is required")
    by_id = {m.route_id: m for m in items}
    ranking = tuple(m.route_id for m in items)

    group = list(items)
    decided = None
    before: list[RouteMetrics] = group
    for k in range(6):
        best = min(_key(m)[k] for m in group)
        kept = [m for m in group if _key(m)[k] == best]
        if len(kept) == 1:
            decided, before, group = k, group, kept
            break
        group = kept

    others: list[RouteMetrics] = []
    tie_routes: list[str] = []
    if len(items) == 1:
        winner, code, reason = items[0], "only_route", "Only one route was found."
    elif decided is None:  # still several after the last key: the lowest id wins
        winner = min(group, key=lambda m: m.route_id)
        ids = sorted(m.route_id for m in group)
        names = ", ".join(ids[:-1]) + f" and {ids[-1]}" if len(ids) > 2 else " and ".join(ids)
        code = "tie"
        tie_routes = ids
        reason = (
            f"Routes {names} are equal on risk, time and distance; Route {winner.route_id} is listed first."
        )
    else:
        winner = group[0]
        code = _REASON_CODES[decided]
        others = [m for m in before if m is not winner]  # already in rank order
        if decided == 0:
            reason = _no_travel_reason(winner, others)
        else:
            prefix = f"Same {_EQUAL_PREFIX[decided]} as {_routes_phrase([m.route_id for m in others])}; "
            reason = (
                f"{prefix}Route {winner.route_id} {_VERDICT[decided]} {_comparison(decided, winner, others)}."
            )

    slower_min: int | None = None
    fastest = by_id.get("A")
    if fastest is not None and winner.route_id != "A" and len(items) > 1:
        delta = _minutes(winner.duration_s) - _minutes(fastest.duration_s)
        if delta > 0:
            slower_min = delta
            reason += f" It is {format_duration(delta)} slower than Route A, the fastest route."

    warnings: list[RiskWarning] = []
    avoids = not _has_no_travel(winner)
    if not avoids:
        warnings.append(RiskWarning("no_safe_route", NO_SAFE_ROUTE_MESSAGE))
    elif _key(winner)[1] > 0:
        warnings.append(
            RiskWarning(
                "severe_on_recommended",
                f"The recommended route still has {_key(winner)[1]} Severe miles. "
                "Check its checkpoints before you leave.",
                {"severe_mi": float(_key(winner)[1])},
            )
        )
    reason_data = _reason_data(
        code,
        winner,
        decided=decided if len(items) > 1 and not tie_routes else None,
        others=others,
        slower_min=slower_min,
        tie_routes=tie_routes,
        avoids=avoids,
    )
    return Recommendation(winner.route_id, code, reason, avoids, ranking, tuple(warnings), reason_data)
