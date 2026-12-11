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
class PlaceCandidate:
    """Another place the same text could mean ("Springfield" is in Illinois, Missouri, Massachusetts...)."""

    query: str  # "Springfield, MO": text the client can send back as the origin or destination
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
class Place:
    query: str
    label: str  # "Denver, CO"; the geocoder's long name when no short one could be built
    lat: float
    lon: float
    full_label: str | None = None  # the geocoder's long display name
    country: str | None = None  # ISO 3166-1 alpha-2, upper case ("US", "CA"); None for typed coordinates
    candidates: tuple[PlaceCandidate, ...] = ()  # only when the text is ambiguous

    def to_json(self) -> dict:
        body: dict = {
            "query": self.query,
            "label": self.label,
            "lat": float(rhu(self.lat, "0.00001")),
            "lon": float(rhu(self.lon, "0.00001")),
        }
        if self.full_label is not None:
            body["full_label"] = self.full_label
        if self.country is not None:
            body["country"] = self.country
        if self.candidates:
            body["candidates"] = [c.to_json() for c in self.candidates]
        return body


@dataclass(frozen=True)
class RoadStep:
    """One maneuver-to-maneuver stretch of a route: the road's reference ("I 80", "US 6; US 191") and name."""

    ref: str
    name: str
    distance_m: float


@dataclass(frozen=True)
class RawRoute:
    """One route exactly as a router returns it (coordinates are ``(lat, lon)``).

    ``seg_dist_m`` / ``seg_dur_s`` are the per-segment annotations concatenated over all legs (``None``
    when the router did not provide them); ``summaries`` are the leg summaries; ``steps`` are the road
    references and names with their length (empty when the router gave none).
    """

    coords: tuple[tuple[float, float], ...]
    distance_m: float
    duration_s: float
    seg_dist_m: tuple[float, ...] | None = None
    seg_dur_s: tuple[float, ...] | None = None
    summaries: tuple[str, ...] = ()
    steps: tuple[RoadStep, ...] = ()


@dataclass(frozen=True)
class RouteGeometry:
    """A parsed route: cumulative miles and *driving* seconds (truck speed cap applied) at every point."""

    coords: tuple[tuple[float, float], ...]
    cum_mi: tuple[float, ...]
    cum_s: tuple[float, ...]
    osrm_duration_s: int
    source: str = "osrm_primary"
    summaries: tuple[str, ...] = ()
    steps: tuple[RoadStep, ...] = ()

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
        """The main roads by distance driven (``("I-25", "I-80")``) when the router gave steps; otherwise the
        leg summaries split on ``", "``, empty parts and duplicates removed, order kept."""
        from .roads import main_roads  # local: roads imports the models

        roads = main_roads(self.steps)
        if roads:
            return roads
        parts = (p.strip() for s in self.summaries for p in s.split(", "))
        return tuple(dict.fromkeys(p for p in parts if p))

    def display_name(self, route_id: str) -> str:
        """``"I-25 · I-80"``, or ``"Route A"`` when the router gave no names."""
        return " · ".join(self.name_parts) if self.name_parts else f"Route {route_id}"

    @cached_property
    def numbered_share(self) -> float | None:
        """Fraction of the miles on numbered highways (Interstate, US, state); None without steps."""
        from .roads import numbered_share  # local: roads imports the models

        return numbered_share(self.steps)

    def with_source(self, source: str) -> RouteGeometry:
        return RouteGeometry(
            self.coords, self.cum_mi, self.cum_s, self.osrm_duration_s, source, self.summaries, self.steps
        )


@dataclass(frozen=True)
class WeatherSeries:
    """Hourly records of one weather cell as the provider returns them (``None``/NaN/text = missing).

    ``times`` are unix seconds at the top of the hour (UTC). Units are the provider's: km/h, mm, cm.
    ``tz`` is the location's IANA time zone when the provider says it (None for synthetic series).
    """

    times: tuple[int, ...]
    wind: tuple[object, ...]  # km/h
    gust: tuple[object, ...]  # km/h
    rain: tuple[object, ...]  # mm in the preceding hour
    showers: tuple[object, ...]  # mm in the preceding hour
    snow: tuple[object, ...]  # cm of snow in the preceding hour
    # Optional columns of the detailed (plan) request; empty means "not requested": every value is missing.
    temp: tuple[object, ...] = ()  # degrees C at 2 m
    apparent: tuple[object, ...] = ()  # degrees C, "feels like"
    code: tuple[object, ...] = ()  # WMO weather code
    visibility: tuple[object, ...] = ()  # metres
    pop: tuple[object, ...] = ()  # precipitation probability, percent
    freezing: tuple[object, ...] = ()  # freezing level height, metres above sea level
    fetched_ts: int = 0  # unix second at which the provider answered (0: unknown)
    tz: str | None = None  # IANA zone of the location as the provider reports it (``timezone=auto``)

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
    temp_c: Decimal | None = None  # coldest of the two records of the slot
    feels_c: Decimal | None = None
    code: int | None = None  # WMO code of the more hazardous record
    freezing_precip: bool = False  # either record has a freezing rain or drizzle code
    visibility_m: Decimal | None = None  # lowest of the two records
    pop_pct: Decimal | None = None  # highest of the two records
    freezing_m: Decimal | None = None  # lowest of the two records


@dataclass(frozen=True)
class HighPoint:
    """A pass or summit found in the elevation profile of a route."""

    mile: float  # exact miles from the origin
    elevation_m: float
    relief_m: float  # how far it stands above the lowest road within the relief window
    other_side_m: float = 0.0  # the same toward the other side (the smaller of the two drops is this one)
    lat: float = 0.0
    lon: float = 0.0
    name: str | None = None  # a name known without asking OpenStreetMap (see domain/crossings.py)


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
    elevation_m: float | None = None  # road elevation from the elevation profile
    high_point: HighPoint | None = None  # set on a checkpoint that was forced onto a pass or summit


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
    temp_f: int | None = None  # shown: rounded up, so "32 F or less" matches the ice rule
    feels_like_f: int | None = None
    condition: str | None = None  # key from `conditions.CONDITION_BY_CODE`
    visibility_mi: float | None = None  # None when 10 miles or more
    precip_probability: int | None = None
    freezing_level_ft: int | None = None
    is_day: bool | None = None
    advisories: tuple[str, ...] = ()  # codes of the advisories that cover this checkpoint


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
    tz: str | None = None  # IANA zone of the place, so the ETA reads in local time


@dataclass(frozen=True)
class RouteSummary:
    miles_by_level: dict[str, float]  # each rounded separately, 0.1
    avg_risk: float  # 0.01
    max_level: str
    checkpoint_count: int
    has_no_travel: bool
