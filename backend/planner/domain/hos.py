"""Hours of Service, minimum rule: driving time -> elapsed time and stops.

The driver starts the trip with full hours available and drives as soon as allowed. Two US FMCSA
property-carrier rules bind on a trip of at most 3,000 miles: a 30-minute break after 8 hours of cumulative
driving and a 10-hour rest after 11 hours of driving. The 14-hour window and the 60/70-hour limits never bind
under these assumptions, so they are not modeled.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

SHIFT_S = 11 * 3600
BREAK_AT_S = 8 * 3600
BREAK_S = 30 * 60
REST_S = 10 * 3600

BREAK = "break_30min"
REST = "rest_10h"


def _clean(driving_s: float) -> float:
    """Drop float accumulation noise (about 1e-10 s): a trip ending exactly at 8 h or 11 h stays exact."""
    return round(driving_s, 6)


def n_rests(driving_s: float) -> int:
    """Rests before driving reaches ``driving_s``: k >= 1 with k * 11 h < D (only if driving continues)."""
    return max(math.ceil(_clean(driving_s) / SHIFT_S) - 1, 0)


def n_breaks(driving_s: float) -> int:
    """Breaks taken before driving reaches ``driving_s``: i >= 0 with i * 11 h + 8 h < D."""
    driving_s = _clean(driving_s)
    if driving_s <= BREAK_AT_S:
        return 0
    return math.ceil((driving_s - BREAK_AT_S) / SHIFT_S)


def elapsed_s(driving_s: float) -> float:
    """Elapsed time since departure for ``driving_s`` seconds of cumulative driving, stops included."""
    return driving_s + n_rests(driving_s) * REST_S + n_breaks(driving_s) * BREAK_S


@dataclass(frozen=True)
class PlannedStop:
    kind: str  # BREAK or REST
    driving_s: float  # cumulative driving when the stop starts
    start_offset_s: float  # elapsed seconds since departure when the stop starts
    duration_s: int


def planned_stops(total_driving_s: float) -> list[PlannedStop]:
    """Every break and rest of a route with ``total_driving_s`` of driving, in order."""
    total_driving_s = _clean(total_driving_s)
    stops: list[PlannedStop] = []
    i = 0
    while i * SHIFT_S + BREAK_AT_S < total_driving_s:
        d = i * SHIFT_S + BREAK_AT_S
        # Before this break: i breaks and i rests (a rest closes every 11 h shift).
        stops.append(PlannedStop(BREAK, d, d + i * (BREAK_S + REST_S), BREAK_S))
        i += 1
    k = 1
    while k * SHIFT_S < total_driving_s:
        d = k * SHIFT_S
        # Before this rest: k breaks (one per shift) and k - 1 rests.
        stops.append(PlannedStop(REST, d, d + k * BREAK_S + (k - 1) * REST_S, REST_S))
        k += 1
    stops.sort(key=lambda s: s.driving_s)
    return stops
