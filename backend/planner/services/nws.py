"""NWS alerts for the routes of a plan: ask for the crossed states, fetch the borders, intersect.

Alerts are advisory. They never change a level, a score or the recommendation, and a failure here never
fails the plan: the status says what happened (`ok`, `partial`, `unavailable`, `not_covered`).
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any

from ..clients.base import Deadline
from ..clients.nws import OBSERVATION_BUDGET_S, NwsUnavailable
from ..domain.geometry import locate, sample_miles
from ..domain.models import Checkpoint, RouteGeometry
from ..domain.nws import SEVERITIES, RouteAlert, alert_url, alerts_along, relevant_to_window, zones_needed
from ..domain.observations import Observation
from ..domain.sampling import arrival_ts
from ..domain.state_boxes import states_crossed
from .common import iso_ts

STATE_SAMPLE_MI = 10.0


@dataclass(frozen=True)
class NwsOutcome:
    status: str  # "ok" | "partial" | "unavailable" | "not_covered"
    fetched_ts: int | None
    per_route: tuple[tuple[RouteAlert, ...], ...]
    alert_count: int  # different alerts that touch at least one route


def unavailable(route_count: int) -> NwsOutcome:
    return NwsOutcome("unavailable", None, ((),) * route_count, 0)


def crossed_states(routes: tuple[RouteGeometry, ...]) -> tuple[str, ...]:
    points = []
    for route in routes:
        for mile in sample_miles(route.distance_mi, STATE_SAMPLE_MI):
            lat, lon, _, _ = locate(route.coords, route.cum_mi, mile)
            points.append((lat, lon))
    return states_crossed(points)


def collect(routes: tuple[RouteGeometry, ...], departure_ts: int, nws: Any, deadline: Deadline) -> NwsOutcome:
    """Alerts along every route. `nws` is a `NwsProvider` or None (no alerts configured)."""
    count = len(routes)
    if nws is None:
        return unavailable(count)
    areas = crossed_states(routes)
    if not areas:
        return NwsOutcome("not_covered", None, ((),) * count, 0)
    try:
        budget = nws.budget(deadline)
        alerts, fetched_ts = nws.active_alerts(areas, budget)
        window_end = max(arrival_ts(r, departure_ts) for r in routes)
        in_force = [a for a in alerts if relevant_to_window(a, departure_ts, window_end)]
        in_force.sort(key=lambda a: SEVERITIES.index(a.severity))  # if time runs out, the worst come first
        shapes, missing = nws.zones(zones_needed(in_force), budget) if in_force else ({}, [])
    except NwsUnavailable:
        return unavailable(count)
    per_route = tuple(tuple(alerts_along(r, departure_ts, in_force, shapes)) for r in routes)
    touching = {entry.alert.id for found in per_route for entry in found}
    # `missing` lists only borders that some alert in force needed: that alert may have been missed.
    return NwsOutcome("partial" if missing else "ok", fetched_ts, per_route, len(touching))


def observed_now(points: list[tuple[float, float]], nws: Any, deadline: Deadline) -> list[Observation | None]:
    """What the nearest weather station reports at each place right now; `None` for a place without one.

    Never raises and never waits long: a place without a fresh report falls back to the forecast.
    """
    nothing: list[Observation | None] = [None] * len(points)
    if nws is None or not points:
        return nothing
    try:
        budget = nws.budget(deadline, OBSERVATION_BUDGET_S)
        with ThreadPoolExecutor(max_workers=len(points)) as pool:
            return list(pool.map(lambda p: nws.observation(p[0], p[1], budget), points))
    except Exception:
        return nothing


def tz_for_mile(checkpoints: list[Checkpoint], mile: float, default: str | None) -> str | None:
    """Time zone of the checkpoint nearest to a mile: the zone the alert's clock times are read in."""
    zoned = [cp for cp in checkpoints if getattr(cp, "tz", None)]
    if not zoned:
        return default
    return min(zoned, key=lambda cp: abs(cp.point.mile - mile)).tz


def alert_json(entry: RouteAlert, tz: str | None) -> dict[str, Any]:
    alert = entry.alert
    return {
        "id": alert.id,
        "event": alert.event,
        "category": alert.category,
        "severity": alert.severity,
        "headline": alert.headline,
        "area": alert.area,
        "sender": alert.sender,
        "from_mi": entry.from_mi,
        "to_mi": entry.to_mi,
        "eta_from_utc": iso_ts(entry.eta_from_ts),
        "eta_to_utc": iso_ts(entry.eta_to_ts),
        "starts_utc": None if alert.start_ts is None else iso_ts(alert.start_ts),
        "ends_utc": None if alert.end_ts is None else iso_ts(alert.end_ts),
        "tz": tz,
        "url": alert_url(alert),
    }


def meta_json(outcome: NwsOutcome) -> dict[str, Any]:
    return {
        "status": outcome.status,
        "fetched_at": None if outcome.fetched_ts is None else iso_ts(outcome.fetched_ts),
        "alert_count": outcome.alert_count,
    }
