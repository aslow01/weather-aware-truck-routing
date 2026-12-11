"""Route parsing, truck speed cap, checkpoints, represented miles, ETAs and stops."""

from __future__ import annotations

import logging
import math
from bisect import bisect_right
from collections.abc import Sequence
from decimal import Decimal

from . import solar
from .elevation import ElevationProfile
from .geometry import haversine_mi, locate
from .hos import elapsed_s, planned_stops
from .models import HighPoint, RawRoute, RouteGeometry, SamplePoint, Stop
from .units import METERS_PER_MILE, MPH_TO_MPS, rhu

log = logging.getLogger(__name__)

DEFAULT_TRUCK_MAX_SPEED_MPH = 65.0
END_TOLERANCE_MI = 0.5
HOUR_S = 3600


# --- 2.5 Route parsing and the truck speed cap ---------------------------------------------------


def _annotations_valid(raw: RawRoute) -> bool:
    n = len(raw.coords)
    dist, dur = raw.seg_dist_m, raw.seg_dur_s
    if dist is None or dur is None or len(dist) != n - 1 or len(dur) != n - 1:
        return False
    return all(isinstance(v, int | float) and math.isfinite(v) and v >= 0 for v in (*dist, *dur))


def parse_route(
    raw: RawRoute,
    *,
    max_speed_mph: float = DEFAULT_TRUCK_MAX_SPEED_MPH,
    source: str = "osrm_primary",
) -> RouteGeometry:
    """Cumulative miles and truck driving seconds at every coordinate.

    Each segment takes ``max(osrm_s, dist_m / cap)``. When the annotations are unusable the haversine
    distances are scaled to OSRM's total and the time is spread in proportion to distance (a warning is
    logged).
    """
    coords = raw.coords
    cap_mps = max_speed_mph * MPH_TO_MPS
    cum_mi = [0.0]
    cum_s = [0.0]
    if _annotations_valid(raw):
        assert raw.seg_dist_m is not None and raw.seg_dur_s is not None
        for dist_m, osrm_s in zip(raw.seg_dist_m, raw.seg_dur_s, strict=True):
            cum_mi.append(cum_mi[-1] + dist_m / METERS_PER_MILE)
            cum_s.append(cum_s[-1] + max(osrm_s, dist_m / cap_mps))
    else:
        log.warning("Route annotations are unusable; using scaled haversine distances.")
        hav = [haversine_mi(*a, *b) for a, b in zip(coords, coords[1:], strict=False)]
        hav_total = sum(hav)
        total_mi = raw.distance_m / METERS_PER_MILE
        scale = total_mi / hav_total if hav_total > 0 else 0.0
        for h in hav:
            cum_mi.append(cum_mi[-1] + h * scale)
        total_mi = cum_mi[-1]
        total_s = max(raw.duration_s, total_mi * METERS_PER_MILE / cap_mps)
        cum_s = [total_s * m / total_mi if total_mi > 0 else 0.0 for m in cum_mi]
    return RouteGeometry(
        coords=tuple(coords),
        cum_mi=tuple(cum_mi),
        cum_s=tuple(cum_s),
        osrm_duration_s=int(rhu(raw.duration_s, 1)),
        source=source,
        summaries=raw.summaries,
        steps=raw.steps,
    )


# --- 2.7 Positions and represented miles ---------------------------------------------------------


def checkpoint_positions(total_mi: float, interval_mi: float) -> list[float]:
    """0, I, 2I, ... while ``k * I < L - 0.5``, then always the destination ``L``."""
    positions: list[float] = []
    k = 0
    while k * interval_mi < total_mi - END_TOLERANCE_MI:
        positions.append(k * interval_mi)
        k += 1
    positions.append(total_mi)
    return positions


def represented_miles(positions: list[float]) -> list[float]:
    """Origin ``(p1 - p0) / 2``, interior ``(p[i+1] - p[i-1]) / 2``, destination ``(pm - pm-1) / 2``."""
    m = len(positions)
    if m < 2:
        return [positions[0]] if positions else []
    out = []
    for i in range(m):
        lo = positions[i - 1] if i > 0 else positions[0]
        hi = positions[i + 1] if i < m - 1 else positions[m - 1]
        out.append((hi - lo) / 2)
    return out


# --- ETAs ------------------------------------------------------------------------------------------


def eta_ts(driving_s: float, departure_ts: int) -> int:
    """``departure + rhu(E / 60, 1)`` minutes, ``E = rhu(elapsed_s(D), 1)``: whole minutes, stops in."""
    elapsed = rhu(elapsed_s(driving_s), 1)
    return departure_ts + 60 * int(rhu(elapsed / Decimal(60), 1))


def driving_at(route: RouteGeometry, mile: float) -> float:
    """Cumulative driving seconds at ``mile``: linear inside a segment (the truck-capped segment time)."""
    if mile <= 0:
        return 0.0
    if mile >= route.distance_mi:
        return route.cum_s[-1]
    _, _, j, f = locate(route.coords, route.cum_mi, mile)
    return route.cum_s[j] + f * (route.cum_s[j + 1] - route.cum_s[j])


def arrival_ts(route: RouteGeometry, departure_ts: int) -> int:
    """``departure + rhu(duration_s / 60, 1)`` minutes."""
    return departure_ts + 60 * int(rhu(Decimal(route.duration_s) / Decimal(60), 1))


def merge_high_points(
    positions: list[float], high_points: Sequence[HighPoint], interval_mi: float
) -> tuple[list[float], dict[float, HighPoint]]:
    """Regular positions plus one forced position per high point, sorted.

    A regular checkpoint closer than a third of the interval (at most 5 miles) to a high point is dropped:
    the high point stands for that stretch, and two checkpoints a mile apart would count it twice. The
    origin and the destination always stay. High points at the very ends are not forced.
    """
    total = positions[-1]
    reach = min(5.0, interval_mi / 3)
    forced = {hp.mile: hp for hp in high_points if 0 < hp.mile < total}
    if not forced:
        return positions, {}
    last = len(positions) - 1
    kept = [
        p for i, p in enumerate(positions) if i in (0, last) or all(abs(p - mile) > reach for mile in forced)
    ]
    merged = sorted({*kept, *forced})
    return merged, forced


def sample_route(
    route: RouteGeometry,
    interval_mi: int,
    departure_ts: int,
    profile: ElevationProfile | None = None,
    high_points: Sequence[HighPoint] = (),
) -> list[SamplePoint]:
    """Checkpoints of a route: positions, represented miles, driving time, ETA and weather slot.

    ``high_points`` (passes and summits from the elevation profile) get a checkpoint of their own, so the
    forecast is read at the crest and not at a valley cell. ``profile`` gives every checkpoint its road
    elevation.
    """
    positions, forced = merge_high_points(
        checkpoint_positions(route.distance_mi, interval_mi), high_points, interval_mi
    )
    represented = represented_miles(positions)
    points = []
    for index, (mile, rep) in enumerate(zip(positions, represented, strict=True)):
        high = forced.get(mile)
        if high is not None:
            lat, lon = high.lat, high.lon
        else:
            lat, lon, _, _ = locate(route.coords, route.cum_mi, mile)
        driving = driving_at(route, mile)
        eta = eta_ts(driving, departure_ts)
        elevation = high.elevation_m if high is not None else (profile.at(mile) if profile else None)
        points.append(
            SamplePoint(
                index=index,
                lat=float(rhu(lat, "0.00001")),
                lon=float(rhu(lon, "0.00001")),
                mile=mile,
                represented_mi=rep,
                driving_s=driving,
                eta_ts=eta,
                slot_ts=eta - eta % HOUR_S,
                elevation_m=elevation,
                high_point=high,
            )
        )
    return points


# --- Stops -----------------------------------------------------------------------------------------


def _mile_at_driving(route: RouteGeometry, driving_s: float) -> float:
    cum_s = route.cum_s
    j = min(max(bisect_right(cum_s, driving_s) - 1, 0), len(cum_s) - 2)
    span = cum_s[j + 1] - cum_s[j]
    f = 0.0 if span <= 0 else min(max((driving_s - cum_s[j]) / span, 0.0), 1.0)
    return route.cum_mi[j] + f * (route.cum_mi[j + 1] - route.cum_mi[j])


def route_stops(route: RouteGeometry, departure_ts: int) -> list[Stop]:
    """Every 30-minute break and 10-hour rest, in order, with mile (0.1) and whole-minute start."""
    stops = []
    for planned in planned_stops(route.cum_s[-1]):
        exact_mile = _mile_at_driving(route, planned.driving_s)
        lat, lon, _, _ = locate(route.coords, route.cum_mi, exact_mile)
        start = departure_ts + 60 * int(rhu(Decimal(str(planned.start_offset_s)) / Decimal(60), 1))
        stops.append(
            Stop(
                kind=planned.kind,
                mile=float(rhu(exact_mile, "0.1")),
                start_ts=start,
                duration_s=planned.duration_s,
                lat=float(rhu(lat, "0.00001")),
                lon=float(rhu(lon, "0.00001")),
            )
        )
    return stops


# --- Night driving -----------------------------------------------------------------------------------

DARK_STEP_S = 300


def after_dark_minutes(route: RouteGeometry, departure_ts: int) -> int:
    """Minutes of driving (stops excluded) with the sun down, in 5-minute steps along the real timeline.

    The truck is where the Hours-of-Service timeline puts it, so a rest in the dark is not counted and a
    drive that crosses sunset or sunrise is cut at the right place.
    """
    total_s = route.cum_s[-1]
    dark_s = 0.0
    start = 0.0
    while start < total_s:
        end = min(start + DARK_STEP_S, total_s)
        middle = (start + end) / 2
        lat, lon, _, _ = locate(route.coords, route.cum_mi, _mile_at_driving(route, middle))
        if not solar.is_day(lat, lon, departure_ts + elapsed_s(middle)):
            dark_s += end - start
        start = end
    return int(rhu(dark_s / 60, 1))
