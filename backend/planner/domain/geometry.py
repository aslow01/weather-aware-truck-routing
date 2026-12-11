"""Spherical geometry: haversine, interpolation, bearing, polyline, route similarity, detour waypoints.

Design sections 2.5, 2.7 and 2.10. Pure functions on ``(lat, lon)`` tuples; distances in miles.
"""

from __future__ import annotations

import math
from bisect import bisect_right
from collections.abc import Iterable, Iterator, Sequence

from .units import rhu

EARTH_RADIUS_MI = 3958.7613
DEG_MI = 69.0934  # miles per degree of latitude, same R
_GRID_DEG = 0.02
_PHI_CAP_DEG = 80.0

LatLon = tuple[float, float]


def haversine_mi(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = p2 - p1
    dlmb = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlmb / 2) ** 2
    return 2 * EARTH_RADIUS_MI * math.asin(min(1.0, math.sqrt(a)))


def interpolate(a: LatLon, b: LatLon, f: float) -> LatLon:
    return (a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f)


def bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dlmb = math.radians(lon2 - lon1)
    y = math.sin(dlmb) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dlmb)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def destination_point(lat: float, lon: float, bearing: float, distance_mi: float) -> LatLon:
    delta = distance_mi / EARTH_RADIUS_MI
    theta = math.radians(bearing)
    p1, l1 = math.radians(lat), math.radians(lon)
    p2 = math.asin(math.sin(p1) * math.cos(delta) + math.cos(p1) * math.sin(delta) * math.cos(theta))
    l2 = l1 + math.atan2(
        math.sin(theta) * math.sin(delta) * math.cos(p1),
        math.cos(delta) - math.sin(p1) * math.sin(p2),
    )
    return math.degrees(p2), (math.degrees(l2) + 540.0) % 360.0 - 180.0


# --- Polyline (Google encoded polyline, precision 5, [lat, lon]) ------------------------------


def _encode_value(value: int, out: list[str]) -> None:
    value = ~(value << 1) if value < 0 else value << 1
    while value >= 0x20:
        out.append(chr((0x20 | (value & 0x1F)) + 63))
        value >>= 5
    out.append(chr(value + 63))


def encode_polyline(points: Sequence[LatLon]) -> str:
    out: list[str] = []
    prev_lat = prev_lon = 0
    for lat, lon in points:
        ilat = math.floor(lat * 1e5 + 0.5)
        ilon = math.floor(lon * 1e5 + 0.5)
        _encode_value(ilat - prev_lat, out)
        _encode_value(ilon - prev_lon, out)
        prev_lat, prev_lon = ilat, ilon
    return "".join(out)


def decode_polyline(encoded: str) -> list[LatLon]:
    points: list[LatLon] = []
    i = lat = lon = 0
    while i < len(encoded):
        deltas = []
        for _ in range(2):
            shift = result = 0
            while True:
                b = ord(encoded[i]) - 63
                i += 1
                result |= (b & 0x1F) << shift
                shift += 5
                if b < 0x20:
                    break
            deltas.append(~(result >> 1) if result & 1 else result >> 1)
        lat += deltas[0]
        lon += deltas[1]
        points.append((lat / 1e5, lon / 1e5))
    return points


# --- Locating a point at a distance along a route ----------------------------------------------


def locate(coords: Sequence[LatLon], cum_mi: Sequence[float], d: float) -> tuple[float, float, int, float]:
    """Return (lat, lon, j, f): the point at distance d lies on segment j at fraction f.

    ``j = bisect_right(cum_mi, d) - 1`` clamped to ``[0, n - 2]``, then back over zero-length segments;
    ``f`` is clamped to ``[0, 1]``.
    """
    if len(coords) == 1:
        return coords[0][0], coords[0][1], 0, 0.0
    j = min(max(bisect_right(cum_mi, d) - 1, 0), len(coords) - 2)
    while j > 0 and cum_mi[j + 1] - cum_mi[j] <= 0:
        j -= 1
    length = cum_mi[j + 1] - cum_mi[j]
    f = 0.0 if length <= 0 else min(max((d - cum_mi[j]) / length, 0.0), 1.0)
    lat, lon = interpolate(coords[j], coords[j + 1], f)
    return lat, lon, j, f


def sample_miles(total_mi: float, step_mi: float) -> list[float]:
    """Distances 0, step, 2*step, ... and always the end of the route."""
    out = []
    k = 0
    while k * step_mi < total_mi - 1e-9:
        out.append(k * step_mi)
        k += 1
    out.append(total_mi)
    return out


def _sample_points(
    coords: Sequence[LatLon], cum_mi: Sequence[float], step_mi: float
) -> Iterator[tuple[float, float, float]]:
    for mile in sample_miles(cum_mi[-1], step_mi):
        lat, lon, _, _ = locate(coords, cum_mi, mile)
        yield mile, lat, lon


# --- Neighbor search within 1 mile (spur and distinctness filters). The grid only speeds it up --------

_NEAR_MI = 1.0

Cell = tuple[int, int]


class SampleIndex:
    """Points in 0.02-degree cells (longitude cells widened by ``1 / cos(phi_max)``, ``phi_max`` <= 80).

    Both cell sides are longer than 1 mile, so every neighbor within 1 mile lies in the 3 x 3 cells around
    a point.
    """

    def __init__(self, points: Iterable[LatLon] = (), *, phi_max_deg: float | None = None) -> None:
        pts = list(points)
        if phi_max_deg is None:
            phi_max_deg = max((abs(lat) for lat, _ in pts), default=0.0)
        self._dlat = _GRID_DEG
        self._dlon = _GRID_DEG / math.cos(math.radians(min(phi_max_deg, _PHI_CAP_DEG)))
        self._cells: dict[Cell, list[LatLon]] = {}
        for lat, lon in pts:
            self.add(lat, lon)

    def _cell(self, lat: float, lon: float) -> Cell:
        return math.floor(lat / self._dlat), math.floor(lon / self._dlon)

    def add(self, lat: float, lon: float) -> None:
        self._cells.setdefault(self._cell(lat, lon), []).append((lat, lon))

    def has_within(self, lat: float, lon: float, radius_mi: float = _NEAR_MI) -> bool:
        ci, cj = self._cell(lat, lon)
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                for plat, plon in self._cells.get((ci + di, cj + dj), ()):
                    if haversine_mi(lat, lon, plat, plon) <= radius_mi:
                        return True
        return False


def corridor_cells(coords: Sequence[LatLon], cum_mi: Sequence[float]) -> SampleIndex:
    """Index of an accepted route sampled every 0.5 mile (plus its end), for the distinctness filter."""
    return SampleIndex((lat, lon) for _, lat, lon in _sample_points(coords, cum_mi, 0.5))


def shared_fraction(coords: Sequence[LatLon], cum_mi: Sequence[float], index: SampleIndex) -> float:
    """Distinctness: fraction of the candidate's 1-mile samples within 1 mile of an accepted route."""
    total = shared = 0
    for _, lat, lon in _sample_points(coords, cum_mi, 1.0):
        total += 1
        shared += index.has_within(lat, lon)
    return shared / total if total else 0.0


SHARED_START_RUN = 3  # consecutive samples off the other route that count as the split


def shared_start_mi(coords: Sequence[LatLon], cum_mi: Sequence[float], index: SampleIndex) -> float:
    """Miles from the start that the route runs within 1 mile of the indexed route, up to where it splits.

    The split is the first of ``SHARED_START_RUN`` consecutive 1-mile samples that are away from the other
    route, so a single point snapped to a parallel ramp does not end the shared stretch. A route that never
    splits shares all of its length.
    """
    samples = list(_sample_points(coords, cum_mi, 1.0))
    away = 0
    for position, (_, lat, lon) in enumerate(samples):
        if index.has_within(lat, lon):
            away = 0
            continue
        away += 1
        if away == SHARED_START_RUN:
            return samples[position - SHARED_START_RUN + 1][0]
    return cum_mi[-1]


def revisit_fraction(coords: Sequence[LatLon], cum_mi: Sequence[float]) -> float:
    """Spur: fraction of 1-mile samples within 1 mile of a sample at least 5 miles earlier (a spur)."""
    samples = list(_sample_points(coords, cum_mi, 1.0))
    index = SampleIndex(phi_max_deg=max((abs(lat) for _, lat, _ in samples), default=0.0))
    revisits = 0
    added = 0
    for mile, lat, lon in samples:
        while added < len(samples) and samples[added][0] <= mile - 5.0:
            index.add(samples[added][1], samples[added][2])
            added += 1
        revisits += index.has_within(lat, lon)
    return revisits / len(samples) if samples else 0.0


# --- Detour waypoints -------------------------------------------------------


def detour_waypoint(
    coords: Sequence[LatLon],
    cum_mi: Sequence[float],
    straight_mi: float,
    fraction: float,
    side: str,
    factor: float,
) -> LatLon:
    """The via point of a detour: ``fraction`` of the primary route, offset sideways, rounded to 4 decimals.

    ``straight_mi`` is the origin-destination haversine ``D``; offset = ``clamp(factor * D, 5, 120)`` miles;
    ``side`` is ``"left"`` (bearing - 90) or ``"right"`` (+ 90); the bearing is local, from the point at
    ``(fraction - 0.02) L`` to the point at ``(fraction + 0.02) L``.
    """
    total = cum_mi[-1]
    lat, lon, _, _ = locate(coords, cum_mi, fraction * total)
    lat0, lon0, _, _ = locate(coords, cum_mi, max(fraction - 0.02, 0.0) * total)
    lat1, lon1, _, _ = locate(coords, cum_mi, min(fraction + 0.02, 1.0) * total)
    bearing = bearing_deg(lat0, lon0, lat1, lon1)
    bearing += -90.0 if side == "left" else 90.0
    offset = min(max(factor * straight_mi, 5.0), 120.0)
    wlat, wlon = destination_point(lat, lon, bearing, offset)
    # Round half up on the decimal repr so the URL (and the fixture key) is identical on every platform.
    return float(rhu(wlat, "0.0001")), float(rhu(wlon, "0.0001"))
