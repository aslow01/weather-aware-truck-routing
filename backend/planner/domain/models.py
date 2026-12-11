"""Plain dataclasses shared by the domain, services and views.

Instants are integer unix seconds (UTC) everywhere in the domain: the domain has no clock and no time zones.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
from functools import cached_property

from .hos import elapsed_s
from .units import rhu


@dataclass(frozen=True)
class Place:
    query: str
    label: str
    lat: float
    lon: float

    def to_json(self) -> dict:
        return {
            "query": self.query,
            "label": self.label,
            "lat": float(rhu(self.lat, "0.00001")),
            "lon": float(rhu(self.lon, "0.00001")),
        }


@dataclass(frozen=True)
class RawRoute:
    """One route exactly as a router returns it (coordinates are ``(lat, lon)``).

    ``seg_dist_m`` / ``seg_dur_s`` are the per-segment annotations concatenated over all legs (``None``
    when the router did not provide them); ``summaries`` are the leg summaries.
    """

    coords: tuple[tuple[float, float], ...]
    distance_m: float
    duration_s: float
    seg_dist_m: tuple[float, ...] | None = None
    seg_dur_s: tuple[float, ...] | None = None
    summaries: tuple[str, ...] = ()


@dataclass(frozen=True)
class RouteGeometry:
    """A parsed route: cumulative miles and *driving* seconds (truck speed cap applied) at every point."""

    coords: tuple[tuple[float, float], ...]
    cum_mi: tuple[float, ...]
    cum_s: tuple[float, ...]
    osrm_duration_s: int
    source: str = "osrm_primary"
    summaries: tuple[str, ...] = ()

    @property
    def distance_mi(self) -> float:
        return self.cum_mi[-1]

    @property
    def driving_s(self) -> int:
        """``rhu(cum_drive_s[n-1], 1)``: driving time without stops."""
        return int(rhu(self.cum_s[-1], 1))

    @property
    def duration_s(self) -> int:
        """``rhu(elapsed_s(cum_drive_s[n-1]), 1)``: driving time plus Hours-of-Service stops."""
        return int(rhu(elapsed_s(self.cum_s[-1]), 1))

    @cached_property
    def name_parts(self) -> tuple[str, ...]:
        """Leg summaries split on ``", "``, empty parts and duplicates removed, order kept."""
        parts = (p.strip() for s in self.summaries for p in s.split(", "))
        return tuple(dict.fromkeys(p for p in parts if p))

    def display_name(self, route_id: str) -> str:
        """``"I 25 · I 80"``, or ``"Route A"`` when the router gave no names."""
        return " · ".join(self.name_parts) if self.name_parts else f"Route {route_id}"

    def with_source(self, source: str) -> RouteGeometry:
        return RouteGeometry(
            self.coords, self.cum_mi, self.cum_s, self.osrm_duration_s, source, self.summaries
        )


@dataclass(frozen=True)
class WeatherSeries:
    """Hourly records of one weather cell as the provider returns them (``None``/NaN/text = missing).

    ``times`` are unix seconds at the top of the hour (UTC). Units are the provider's: km/h, mm, cm.
    """

    times: tuple[int, ...]
    wind: tuple[object, ...]  # km/h
    gust: tuple[object, ...]  # km/h
    rain: tuple[object, ...]  # mm in the preceding hour
    showers: tuple[object, ...]  # mm in the preceding hour
    snow: tuple[object, ...]  # cm of snow in the preceding hour

    @cached_property
    def index(self) -> dict[int, int]:
        return {t: i for i, t in enumerate(self.times)}

    @property
    def first_time(self) -> int:
        return self.times[0]

    @property
    def last_time(self) -> int:
        return self.times[-1]


@dataclass(frozen=True)
class RawConditions:
    """Conditions of one hour slot in provider units, ready for conversion."""

    wind_kmh: Decimal
    gust_kmh: Decimal | None  # None: gusts missing
    rain_mm: Decimal  # rain + showers
    snow_cm: Decimal
    slot_ts: int  # slot start T (unix seconds)
    filled: bool


@dataclass(frozen=True)
class SamplePoint:
    """A checkpoint position on a route, before weather."""

    index: int
    lat: float  # 5 decimals, half up
    lon: float
    mile: float  # exact miles from the origin
    represented_mi: float
    driving_s: float  # cumulative driving seconds at this point
    eta_ts: int  # whole minutes, stops included
    slot_ts: int  # floor_hour(eta_ts)


@dataclass(frozen=True)
class Stop:
    kind: str  # "break_30min" | "rest_10h"
    mile: float  # rounded to 0.1
    start_ts: int  # whole minutes
    duration_s: int
    lat: float = 0.0  # where the truck is when the stop starts (5 decimals)
    lon: float = 0.0


@dataclass(frozen=True)
class CheckpointWeather:
    """Values as displayed: wind and gusts truncated, rain and snow truncated."""

    forecast_ts: int  # slot start
    wind_mph: int
    gust_mph: int | None
    rain_in_hr: Decimal
    snow_in_hr: Decimal
    filled: bool


@dataclass(frozen=True)
class Checkpoint:
    point: SamplePoint
    weather: CheckpointWeather
    levels: dict[str, str]
    load_rule: str
    level: str
    score: int
    reasons: list[str] = field(default_factory=list)
    decider: dict | None = None
    reasons_data: list[dict] = field(default_factory=list)


@dataclass(frozen=True)
class RouteSummary:
    miles_by_level: dict[str, float]  # each rounded separately, 0.1
    avg_risk: float  # 0.01
    max_level: str
    checkpoint_count: int
    has_no_travel: bool
