"""Heatmap lattice and frame packing.

The lattice covers a corridor around every route with at most 200 nodes; each node is evaluated for 49 hourly
slots with the same slot rule and classification as the checkpoints.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

from ..errors import ApiError, BeyondForecast
from .geometry import DEG_MI, locate, sample_miles
from .models import WeatherSeries
from .risk import final_score
from .units import cm_to_in_hr, display_wind, kmh_to_mph, mm_to_in_hr, rhu, to_x1000
from .weather_time import HOUR_S, WeatherIncomplete, conditions_for_slot, floor_hour

MAX_NODES = 200
MAX_ITERATIONS = 40
GROWTH = 1.1
MIN_SPACING_MI = 8.0
MAX_SPACING_MI = 50.0
FRAMES = 49  # hours 0..48
NO_DATA = -1


class RouteLike(Protocol):
    coords: Sequence[tuple[float, float]]
    cum_mi: Sequence[float]


@dataclass(frozen=True)
class Lattice:
    """Node centers (``lats``/``lons`` rounded half up to 4 decimals) in ``(i, j)`` order."""

    spacing_mi: float
    half_width_mi: float
    dlat: float
    dlon: float
    nodes: tuple[tuple[int, int], ...]
    lats: tuple[float, ...]
    lons: tuple[float, ...]

    @property
    def count(self) -> int:
        return len(self.nodes)

    def cell_json(self) -> dict[str, float]:
        """The ``cell`` object of the heatmap response."""
        return {
            "dlat": float(rhu(self.dlat, "0.0001")),
            "dlon": float(rhu(self.dlon, "0.0001")),
            "spacing_mi": float(rhu(self.spacing_mi, "0.1")),
            "half_width_mi": float(rhu(self.half_width_mi, "0.1")),
        }


def initial_spacing_mi(longest_route_mi: float) -> float:
    """``s = clamp(Lmax / 40, 8, 50)`` miles."""
    return min(max(longest_route_mi / 40.0, MIN_SPACING_MI), MAX_SPACING_MI)


def half_width_mi(spacing_mi: float) -> float:
    """``W = 2s`` when ``s <= 25``, else ``W = s`` (wide corridors on long trips stay under the node cap)."""
    return 2.0 * spacing_mi if spacing_mi <= 25.0 else spacing_mi


def _mark_nodes(
    routes: Sequence[RouteLike],
    s: float,
    w: float,
    origin: tuple[float, float],
    step: tuple[float, float],
    cos_mid: float,
) -> set[tuple[int, int]]:
    lat0, lon0 = origin
    dlat, dlon = step
    rows = math.ceil(w / s) + 1
    marked: set[tuple[int, int]] = set()
    w2 = w * w
    for route in routes:
        for mile in sample_miles(route.cum_mi[-1], s / 2.0):
            lat, lon, _, _ = locate(route.coords, route.cum_mi, mile)
            cols = math.ceil(w / (s * math.cos(math.radians(lat)) / cos_mid)) + 1
            i0 = math.floor((lat - lat0) / dlat)
            j0 = math.floor((lon - lon0) / dlon)
            for i in range(i0 - rows, i0 + rows + 1):
                clat = lat0 + (i + 0.5) * dlat
                dy = (clat - lat) * DEG_MI
                if dy * dy > w2:
                    continue
                cos_row = math.cos(math.radians((clat + lat) / 2.0))
                for j in range(j0 - cols, j0 + cols + 1):
                    dx = (lon0 + (j + 0.5) * dlon - lon) * DEG_MI * cos_row
                    if dx * dx + dy * dy <= w2:
                        marked.add((i, j))
    return marked


def build_lattice(routes: Sequence[RouteLike]) -> Lattice:
    """Lattice with at most 200 nodes covering ``W`` miles around every route (spacing grows x1.1 to fit)."""
    lats = [p[0] for r in routes for p in r.coords]
    lons = [p[1] for r in routes for p in r.coords]
    min_lat, min_lon = min(lats), min(lons)
    cos_mid = math.cos(math.radians((min_lat + max(lats)) / 2.0))
    s = initial_spacing_mi(max(r.cum_mi[-1] for r in routes))
    for _ in range(MAX_ITERATIONS):
        w = half_width_mi(s)
        dlat = s / DEG_MI
        dlon = s / (DEG_MI * cos_mid)
        lat0 = min_lat - w / DEG_MI
        lon0 = min_lon - w / (DEG_MI * cos_mid)
        marked = _mark_nodes(routes, s, w, (lat0, lon0), (dlat, dlon), cos_mid)
        if len(marked) <= MAX_NODES:
            nodes = tuple(sorted(marked))
            return Lattice(
                spacing_mi=s,
                half_width_mi=w,
                dlat=dlat,
                dlon=dlon,
                nodes=nodes,
                lats=tuple(float(rhu(lat0 + (i + 0.5) * dlat, "0.0001")) for i, _ in nodes),
                lons=tuple(float(rhu(lon0 + (j + 0.5) * dlon, "0.0001")) for _, j in nodes),
            )
        s *= GROWTH
    raise ApiError("The heatmap lattice did not fit within the node limit.")


@dataclass(frozen=True)
class HeatmapFrames:
    """Node-major arrays: node ``p``, slot ``h`` at ``p * hours + h``; ``-1`` = no data."""

    count: int
    hours: int
    risk: list[int]
    wind_mph: list[int]
    rain_in_hr_x1000: list[int]
    snow_in_hr_x1000: list[int]


def heatmap_start(departure_ts: int) -> int:
    """First slot start: ``floor_hour(departure)``."""
    return floor_hour(departure_ts)


def pack_frames(
    series_per_node: Sequence[WeatherSeries | None],
    start_ts: int,
    weight_lb: int,
    hours: int = FRAMES,
) -> HeatmapFrames:
    """Classify every node for every hourly slot. A node without a series, or a slot outside the series or
    without data, is ``-1`` in all four arrays at that index."""
    risk: list[int] = []
    wind: list[int] = []
    rain: list[int] = []
    snow: list[int] = []
    for series in series_per_node:
        for h in range(hours):
            if series is None:
                values = None
            else:
                try:
                    raw = conditions_for_slot(series, start_ts + h * HOUR_S)
                except (BeyondForecast, WeatherIncomplete):
                    values = None
                else:
                    mph = kmh_to_mph(raw.wind_kmh)
                    rain_in = mm_to_in_hr(raw.rain_mm)
                    snow_in = cm_to_in_hr(raw.snow_cm)
                    values = (
                        final_score(mph, rain_in, snow_in, weight_lb),
                        display_wind(mph),
                        to_x1000(rain_in),
                        to_x1000(snow_in),
                    )
            for out, value in zip((risk, wind, rain, snow), values or (NO_DATA,) * 4, strict=True):
                out.append(value)
    return HeatmapFrames(len(series_per_node), hours, risk, wind, rain, snow)
