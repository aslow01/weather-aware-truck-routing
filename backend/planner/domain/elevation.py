"""Road elevation along a route: the profile, its passes and summits, and the miles to sample for them.

Open-Meteo's elevation endpoint counts every coordinate as one call (600 a minute on the free tier), so the
search is done in two steps and the number of coordinates is kept small:

1. A coarse profile, one elevation every 5 miles of road (more on very long trips, see `profile_step`).
   A *candidate* is a local top of the profile (the highest road within 15 miles on both sides) that stands
   at least 1,000 ft above the lowest road within 30 miles on one side and 200 ft above it on the other
   side. The bar is lower than the final one because a 5-mile sample seldom lands on the crest.
2. Each candidate is looked at again, 1 mile apart over 5 miles on both sides, to find the crest. It is a
   *high point* only if the crest stands at least 1,500 ft above the lowest road on one side and 300 ft on
   the other, so a road that only climbs to a plateau, or that ends on high ground, has none.
"""

from __future__ import annotations

import math
from bisect import bisect_left, bisect_right
from collections.abc import Sequence
from dataclasses import dataclass

from .geometry import locate
from .models import HighPoint, RouteGeometry

FT = 0.3048
MIN_STEP_MI = 5.0
MAX_PROFILE_POINTS = 360  # coordinates of all the routes of a plan, before de-duplication
MAX_PASS_STEP_MI = 8.0  # on a coarser profile (a very long trip) passes are not looked for
PEAK_WINDOW_MI = 15.0  # a high point is the highest road within this distance on both sides
RELIEF_WINDOW_MI = 30.0  # how far to look for the valleys on both sides
CANDIDATE_RELIEF_M = 1000 * FT
CANDIDATE_OTHER_SIDE_M = 200 * FT
MIN_RELIEF_M = 1500 * FT
MIN_OTHER_SIDE_M = 300 * FT
REFINE_STEP_MI = 1.0
MAX_CANDIDATES = 4  # per route; the ones with the most relief win


@dataclass(frozen=True)
class ElevationProfile:
    """Elevation in metres at increasing miles from the origin (both tuples have the same length)."""

    miles: tuple[float, ...]
    meters: tuple[float, ...]
    step_mi: float = MIN_STEP_MI

    def at(self, mile: float) -> float:
        """Linear interpolation, clamped to the first and last sample."""
        miles = self.miles
        if mile <= miles[0]:
            return self.meters[0]
        if mile >= miles[-1]:
            return self.meters[-1]
        i = bisect_right(miles, mile)
        span = miles[i] - miles[i - 1]
        f = 0.0 if span <= 0 else (mile - miles[i - 1]) / span
        return self.meters[i - 1] + f * (self.meters[i] - self.meters[i - 1])


def profile_step(total_route_mi: float) -> float:
    """Miles between profile samples: 5, or more when the routes together are too long for the budget."""
    return max(MIN_STEP_MI, float(math.ceil(total_route_mi / MAX_PROFILE_POINTS)))


def profile_miles(total_mi: float, step_mi: float = MIN_STEP_MI) -> list[float]:
    """0, step, 2 * step ... and the end of the route (the last gap can be shorter)."""
    miles = []
    k = 0
    while k * step_mi < total_mi - 0.05:
        miles.append(k * step_mi)
        k += 1
    miles.append(total_mi)
    return miles


def profile_points(route: RouteGeometry, miles: Sequence[float]) -> list[tuple[float, float]]:
    """(lat, lon) of each mile, 4 decimals (about 11 m: finer than the 90 m elevation model)."""
    out = []
    for mile in miles:
        lat, lon, _, _ = locate(route.coords, route.cum_mi, mile)
        out.append((round(lat, 4), round(lon, 4)))
    return out


def find_candidates(profile: ElevationProfile) -> list[HighPoint]:
    """Likely passes and summits of a coarse profile, in route order (the strongest few)."""
    if profile.step_mi > MAX_PASS_STEP_MI:
        return []
    miles, meters = profile.miles, profile.meters
    n = len(miles)
    found: list[HighPoint] = []
    for i in range(1, n - 1):
        here = meters[i]
        lo = bisect_left(miles, miles[i] - PEAK_WINDOW_MI)
        hi = bisect_right(miles, miles[i] + PEAK_WINDOW_MI)
        if any(meters[j] > here or (meters[j] == here and j < i) for j in range(lo, hi)):
            continue
        left = meters[bisect_left(miles, miles[i] - RELIEF_WINDOW_MI) : i]
        right = meters[i + 1 : bisect_right(miles, miles[i] + RELIEF_WINDOW_MI)]
        if not left or not right:
            continue
        drops = sorted((here - min(left), here - min(right)), reverse=True)
        if drops[0] >= CANDIDATE_RELIEF_M and drops[1] >= CANDIDATE_OTHER_SIDE_M:
            found.append(HighPoint(mile=miles[i], elevation_m=here, relief_m=drops[0], other_side_m=drops[1]))
    found.sort(key=lambda hp: -hp.relief_m)
    return sorted(found[:MAX_CANDIDATES], key=lambda hp: hp.mile)


def refine_miles(candidate: HighPoint, total_mi: float, step_mi: float = MIN_STEP_MI) -> list[float]:
    """Miles 1 apart around a candidate (one profile step on each side), inside the route."""
    steps = int(step_mi / REFINE_STEP_MI)
    miles = [candidate.mile + k * REFINE_STEP_MI for k in range(-steps, steps + 1)]
    return [m for m in miles if 0.0 <= m <= total_mi]


def refine_high_point(
    candidate: HighPoint, miles: Sequence[float], meters: Sequence[float], route: RouteGeometry
) -> HighPoint | None:
    """The crest of a candidate, or ``None`` when, seen from the crest, it is not a pass after all.

    The crest is the highest fine sample (the earliest on a tie). Relief is measured again from it: the
    valleys stay where the coarse profile found them, the top is higher.
    """
    best = max(range(len(miles)), key=lambda k: (meters[k], -k))
    rise = max(meters[best] - candidate.elevation_m, 0.0)
    relief = candidate.relief_m + rise
    other = candidate.other_side_m + rise
    if relief < MIN_RELIEF_M or other < MIN_OTHER_SIDE_M:
        return None
    lat, lon, _, _ = locate(route.coords, route.cum_mi, miles[best])
    return HighPoint(
        mile=miles[best],
        elevation_m=candidate.elevation_m + rise,
        relief_m=relief,
        other_side_m=other,
        lat=round(lat, 5),
        lon=round(lon, 5),
    )
