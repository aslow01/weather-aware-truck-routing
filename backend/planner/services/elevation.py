"""Elevation profile and high points of the routes of a plan.

Open-Meteo counts each coordinate of an elevation request as one call, so a plan asks for few of them: one
coarse profile of all the routes together (shared miles once), then a close look around at most four
candidates per route (see `domain/elevation.py`). An elevation failure is not a plan failure: the plan is
made without profile or high points, as it was before.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass

from django.conf import settings

from ..clients.base import Deadline
from ..clients.factory import Clients
from ..domain.crossings import clamp_around, with_known_crossing
from ..domain.elevation import (
    ElevationProfile,
    find_candidates,
    profile_miles,
    profile_points,
    profile_step,
    refine_high_point,
    refine_miles,
)
from ..domain.models import HighPoint, RouteGeometry
from ..errors import ApiError

logger = logging.getLogger(__name__)

RESERVE_S = 25.0  # time left for weather and the rest of the plan
MIN_BUDGET_S = 3.0


@dataclass(frozen=True)
class RouteElevation:
    profile: ElevationProfile
    high_points: tuple[HighPoint, ...]


ELEVATION_OK = "ok"
ELEVATION_UNAVAILABLE = "unavailable"  # asked for and not had: the plan says so
ELEVATION_OFF = "off"  # no provider at all (nothing was asked for)


def route_elevations(
    routes: Sequence[RouteGeometry], clients: Clients, deadline: Deadline
) -> tuple[list[RouteElevation | None], str]:
    """One entry per route and a status; ``None`` everywhere when the service is missing, slow or down."""
    nothing: list[RouteElevation | None] = [None] * len(routes)
    provider = clients.elevation
    if provider is None:
        return nothing, ELEVATION_OFF
    budget = min(settings.WTR_ELEVATION_BUDGET_S, deadline.remaining() - RESERVE_S)
    if budget < MIN_BUDGET_S:
        return nothing, ELEVATION_UNAVAILABLE
    bounded = Deadline(clients.clock, budget)
    step = profile_step(sum(r.distance_mi for r in routes))
    try:
        grids = [profile_miles(r.distance_mi, step) for r in routes]
        points = [profile_points(r, g) for r, g in zip(routes, grids, strict=True)]
        values = provider.elevations([p for route_points in points for p in route_points], bounded)
        profiles, start = [], 0
        for grid in grids:
            profiles.append(ElevationProfile(tuple(grid), tuple(values[start : start + len(grid)]), step))
            start += len(grid)
        candidates = [find_candidates(p) for p in profiles]
        high, crests_ok = _crests(routes, candidates, step, clients, bounded)
    except ApiError as error:
        logger.warning("elevation unavailable (%s); planning without it", error.code)
        return nothing, ELEVATION_UNAVAILABLE
    found = [apply_known_crossings(RouteElevation(p, tuple(h))) for p, h in zip(profiles, high, strict=True)]
    return found, ELEVATION_OK if crests_ok else ELEVATION_UNAVAILABLE


def apply_known_crossings(found: RouteElevation) -> RouteElevation:
    """Signed names and heights for the high points the table knows; a tunnel also caps the profile."""
    profile = found.profile
    fixed = []
    for high in found.high_points:
        better, crossing = with_known_crossing(high)
        fixed.append(better)
        if crossing is not None and crossing.tunnel:
            profile = clamp_around(profile, high.mile, crossing.elevation_m)
    return RouteElevation(profile, tuple(fixed))


def _crests(
    routes: Sequence[RouteGeometry],
    candidates: list[list[HighPoint]],
    step: float,
    clients: Clients,
    deadline: Deadline,
) -> tuple[list[list[HighPoint]], bool]:
    """Find the crest of each candidate and keep those that are passes. A failed close look keeps none."""
    assert clients.elevation is not None
    wanted = [
        [(hp, refine_miles(hp, r.distance_mi, step)) for hp in hps]
        for r, hps in zip(routes, candidates, strict=True)
    ]
    flat = [
        point
        for r, items in zip(routes, wanted, strict=True)
        for _, miles in items
        for point in profile_points(r, miles)
    ]
    if not flat:
        return [[] for _ in routes], True
    try:
        values = clients.elevation.elevations(flat, deadline)
    except ApiError as error:
        logger.warning("crest elevation unavailable (%s); no high points", error.code)
        return [[] for _ in routes], False
    result: list[list[HighPoint]] = []
    start = 0
    for route, items in zip(routes, wanted, strict=True):
        crests = []
        for hp, miles in items:
            crest = refine_high_point(hp, miles, values[start : start + len(miles)], route)
            start += len(miles)
            if crest is not None:
                crests.append(crest)
        result.append(crests)
    return result, True
