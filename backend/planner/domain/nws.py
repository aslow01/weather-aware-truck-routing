"""National Weather Service alerts along a route: which alerts matter, where the truck meets them and when.

Pure functions. An alert covers either a polygon of its own or a list of forecast zones; a zone is a
polygon fetched once and kept. A stretch of road is "under" an alert when the road is inside the area *and*
the truck gets there while the alert is in force: a warning that ends at 8 AM does not concern a truck that
passes at noon.
"""

from __future__ import annotations

import math
import re
import unicodedata
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from urllib.parse import quote

from .geometry import locate, sample_miles
from .models import RouteGeometry
from .sampling import driving_at, eta_ts

LatLon = tuple[float, float]
BBox = tuple[float, float, float, float]  # south, north, west, east

SAMPLE_STEP_MI = 1.0
MERGE_GAP_MI = 3.0  # two covered stretches closer than this are one
SIMPLIFY_DEG = 0.004  # about 0.3 mile: the polygon edge may move this much
MAX_PER_ROUTE = 12
_ZONE_ID = re.compile(r"^[A-Z]{2}[CZ][0-9]{3}$")
_EVENT = re.compile(r"^[A-Za-z][A-Za-z ]{2,79}$")  # "Winter Storm Warning": letters and spaces, nothing else
_INDEX_CELL_DEG = (
    0.5  # the road samples are bucketed in cells this wide, so a polygon only tests its own cells
)
_OFFICE = re.compile(r"^[A-Z0-9]{3}([A-Z0-9]{3})$")
SEVERITIES = ("Extreme", "Severe", "Moderate", "Minor", "Unknown")

# Event name (lower case) contains -> category. The first match wins, so "wind chill" is cold, not wind.
# Events that do not concern a truck on a road (fire weather, heat, marine, coastal, air quality, frost
# and freeze for crops) match nothing and are left out.
_CATEGORIES: tuple[tuple[str, str], ...] = (
    ("wind chill", "cold"),
    ("extreme cold", "cold"),
    ("cold weather", "cold"),  # the Cold Weather Advisory that replaced the Wind Chill Advisory in 2024
    ("freezing fog", "visibility"),
    ("blizzard", "winter"),
    ("winter storm", "winter"),
    ("winter weather", "winter"),
    ("ice storm", "winter"),
    ("lake effect snow", "winter"),
    ("snow squall", "winter"),
    ("heavy snow", "winter"),
    ("freezing rain", "winter"),
    ("freezing drizzle", "winter"),
    ("sleet", "winter"),
    ("avalanche", "winter"),
    ("high wind", "wind"),
    ("extreme wind", "wind"),
    ("wind advisory", "wind"),
    ("fog", "visibility"),
    ("dust", "visibility"),
    ("smoke", "visibility"),
    ("ashfall", "visibility"),
    ("flash flood", "flood"),
    ("flood", "flood"),
    ("tornado", "storm"),
    ("severe thunderstorm", "storm"),
    ("tropical", "storm"),
    ("hurricane", "storm"),
    ("storm surge", "storm"),
    ("special weather statement", "storm"),  # squalls, fog, gusty winds, thunderstorms: the text says which
)
_EXCLUDED = ("coastal", "lakeshore", "marine", "small craft", "beach", "surf", "rip current")


def categorize(event: str) -> str | None:
    """The kind of alert that concerns a truck, or None for events that do not (fire weather, heat...)."""
    name = event.casefold()
    if any(word in name for word in _EXCLUDED):
        return None
    for needle, category in _CATEGORIES:
        if needle in name:
            return category
    return None


# --- Areas -----------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Shape:
    """An area as simplified outer rings (holes are ignored: they are rare in forecast zones) and a box."""

    rings: tuple[tuple[LatLon, ...], ...]
    bbox: BBox

    def contains(self, lat: float, lon: float) -> bool:
        south, north, west, east = self.bbox
        if not (south <= lat <= north and west <= lon <= east):
            return False
        return any(_inside(ring, lat, lon) for ring in self.rings)


def _inside(ring: Sequence[LatLon], lat: float, lon: float) -> bool:
    """Ray casting toward the east, on (lat, lon) pairs."""
    inside = False
    previous = ring[-1]
    for current in ring:
        (lat1, lon1), (lat2, lon2) = previous, current
        if (lat1 > lat) != (lat2 > lat):
            crossing = lon1 + (lat - lat1) / (lat2 - lat1) * (lon2 - lon1)
            if lon < crossing:
                inside = not inside
        previous = current
    return inside


def simplify_ring(ring: Sequence[LatLon], tolerance: float = SIMPLIFY_DEG) -> tuple[LatLon, ...]:
    """Douglas-Peucker on a closed ring (the first point is not repeated at the end), without recursion."""
    points = list(ring)
    if len(points) > 1 and points[0] == points[-1]:
        points.pop()
    if len(points) <= 4:
        return tuple(points)
    # Split the ring at its two farthest-apart anchors so both halves are open polylines.
    anchor = max(range(len(points)), key=lambda i: _planar(points[0], points[i]))
    halves = [points[: anchor + 1], points[anchor:] + [points[0]]]
    kept: list[LatLon] = []
    for half in halves:
        simplified = _douglas_peucker(half, tolerance)
        kept.extend(simplified[:-1])
    return tuple(kept)


def _planar(a: LatLon, b: LatLon) -> float:
    return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2


def _distance_to_segment(p: LatLon, a: LatLon, b: LatLon) -> float:
    dy, dx = b[0] - a[0], b[1] - a[1]
    length2 = dy * dy + dx * dx
    if length2 == 0:
        return math.sqrt(_planar(p, a))
    t = max(0.0, min(1.0, ((p[0] - a[0]) * dy + (p[1] - a[1]) * dx) / length2))
    return math.sqrt(_planar(p, (a[0] + t * dy, a[1] + t * dx)))


def _douglas_peucker(points: list[LatLon], tolerance: float) -> list[LatLon]:
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        first, last = stack.pop()
        far, far_distance = -1, 0.0
        for i in range(first + 1, last):
            d = _distance_to_segment(points[i], points[first], points[last])
            if d > far_distance:
                far, far_distance = i, d
        if far_distance > tolerance and far >= 0:
            keep[far] = True
            stack.append((first, far))
            stack.append((far, last))
    return [p for p, k in zip(points, keep, strict=True) if k]


def parse_shape(geometry: Any) -> Shape | None:
    """A GeoJSON Polygon or MultiPolygon as a `Shape`; None for anything else or a malformed one."""
    if not isinstance(geometry, Mapping):
        return None
    kind, coordinates = geometry.get("type"), geometry.get("coordinates")
    if kind == "Polygon":
        polygons = [coordinates]
    elif kind == "MultiPolygon":
        polygons = coordinates
    else:
        return None
    rings: list[tuple[LatLon, ...]] = []
    try:
        for polygon in polygons:
            outer = [(float(lat), float(lon)) for lon, lat in polygon[0]]
            if not all(math.isfinite(v) for point in outer for v in point):
                return None
            simple = simplify_ring(outer)
            if len(simple) >= 3:
                rings.append(simple)
    except (TypeError, ValueError, IndexError):
        return None
    if not rings:
        return None
    lats = [p[0] for ring in rings for p in ring]
    lons = [p[1] for ring in rings for p in ring]
    return Shape(tuple(rings), (min(lats), max(lats), min(lons), max(lons)))


# --- Alerts ----------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Alert:
    id: str
    event: str
    category: str
    severity: str
    headline: str
    area: str
    sender: str
    office: str | None  # three-letter forecast office ("CYS"), for the link
    start_ts: int | None
    end_ts: int | None
    zone_ids: tuple[str, ...]
    shape: Shape | None  # the alert's own polygon, when it has one


def _timestamp(value: Any) -> int | None:
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return int(moment.timestamp())


_DROPPED_KINDS = frozenset({"Cc", "Cf", "Cs", "Co", "Cn"})  # controls, invisible and bidirectional marks


def _text(value: Any, limit: int) -> str:
    """NWS text without control or invisible characters (none belongs on a screen); blanks squeezed."""
    if not isinstance(value, str):
        return ""
    clean = "".join(
        " " if ch.isspace() else ch for ch in value if unicodedata.category(ch) not in _DROPPED_KINDS
    )
    return " ".join(clean.split())[:limit]


def zone_id(url_or_id: Any) -> str | None:
    """`WYZ106` from `https://api.weather.gov/zones/forecast/WYZ106` (or the id itself); None when odd."""
    if not isinstance(url_or_id, str):
        return None
    tail = url_or_id.rstrip("/").rsplit("/", 1)[-1]
    return tail if _ZONE_ID.match(tail) else None


def parse_alerts(body: Any) -> list[Alert]:
    """The alerts of an `/alerts/active` answer that matter to a truck; malformed entries are skipped."""
    features = body.get("features") if isinstance(body, Mapping) else None
    if not isinstance(features, list):
        return []
    found: list[Alert] = []
    for feature in features:
        alert = _parse_alert(feature)
        if alert is not None:
            found.append(alert)
    return found


def _parse_alert(feature: Any) -> Alert | None:
    if not isinstance(feature, Mapping) or not isinstance(feature.get("properties"), Mapping):
        return None
    props = feature["properties"]
    event = _text(props.get("event"), 80)
    category = categorize(event) if _EVENT.match(event) else None
    ident = props.get("id")
    if category is None or not isinstance(ident, str) or props.get("messageType") == "Cancel":
        return None
    if props.get("status") not in (None, "Actual"):
        return None
    start = (
        _timestamp(props.get("onset")) or _timestamp(props.get("effective")) or _timestamp(props.get("sent"))
    )
    end = _timestamp(props.get("ends")) or _timestamp(props.get("expires"))
    if start is None and end is None:
        return None
    zones = props.get("affectedZones")
    zone_ids = tuple(dict.fromkeys(z for z in (zone_id(u) for u in zones or []) if z))[:80]
    shape = parse_shape(feature.get("geometry"))
    if shape is None and not zone_ids:
        return None
    severity = props.get("severity")
    parameters = props.get("parameters")
    awips = parameters.get("AWIPSidentifier") if isinstance(parameters, Mapping) else None
    office = None
    if isinstance(awips, list) and awips and isinstance(awips[0], str):
        match = _OFFICE.match(awips[0])
        office = match.group(1) if match else None
    return Alert(
        id=ident[:200],
        event=event,
        category=category,
        severity=severity if severity in SEVERITIES else "Unknown",
        headline=_text(props.get("headline"), 300),
        area=_text(props.get("areaDesc"), 200),
        sender=_text(props.get("senderName"), 80),
        office=office,
        start_ts=start,
        end_ts=end,
        zone_ids=zone_ids,
        shape=shape,
    )


def relevant_to_window(alert: Alert, window_start: int, window_end: int) -> bool:
    """Cheap test before any polygon is fetched: is the alert in force at some time of the whole trip?"""
    if alert.start_ts is not None and alert.start_ts > window_end:
        return False
    return alert.end_ts is None or alert.end_ts >= window_start


@dataclass(frozen=True)
class RouteAlert:
    alert: Alert
    from_mi: float
    to_mi: float
    eta_from_ts: int
    eta_to_ts: int


def alerts_along(
    route: RouteGeometry,
    departure_ts: int,
    alerts: Iterable[Alert],
    zones: Mapping[str, Shape],
) -> list[RouteAlert]:
    """Where and when the truck is under each alert, sorted by the mile where it starts.

    A mile is covered when it lies inside the alert's area and the truck's ETA there is inside the alert's
    time window. Consecutive covered miles (gaps under 3 miles joined) make one entry; an alert met twice
    gives two entries.
    """
    samples = []
    cells: dict[tuple[int, int], list[int]] = defaultdict(list)
    for mile in sample_miles(route.distance_mi, SAMPLE_STEP_MI):
        lat, lon, _, _ = locate(route.coords, route.cum_mi, mile)
        cells[_cell(lat, lon)].append(len(samples))
        samples.append((mile, lat, lon, eta_ts(driving_at(route, mile), departure_ts)))
    found: list[RouteAlert] = []
    for alert in alerts:
        shapes = (
            [alert.shape] if alert.shape is not None else [zones[z] for z in alert.zone_ids if z in zones]
        )
        if not shapes:
            continue
        # Only the samples in the cells a polygon's box touches are tested against it (a storm day can bring
        # a hundred alerts and several thousand road samples).
        candidates: set[int] = set()
        for shape in shapes:
            south, north, west, east = shape.bbox
            (row0, col0), (row1, col1) = _cell(south, west), _cell(north, east)
            for row in range(row0, row1 + 1):
                for col in range(col0, col1 + 1):
                    candidates.update(cells.get((row, col), ()))
        covered = []
        for index in sorted(candidates):
            mile, lat, lon, eta = samples[index]
            if alert.start_ts is not None and eta < alert.start_ts:
                continue
            if alert.end_ts is not None and eta > alert.end_ts:
                continue
            if any(shape.contains(lat, lon) for shape in shapes):
                covered.append((mile, eta))
        found.extend(_stretches(alert, covered, route.distance_mi))
    return merge_same_event(found)


def _cell(lat: float, lon: float) -> tuple[int, int]:
    return math.floor(lat / _INDEX_CELL_DEG), math.floor(lon / _INDEX_CELL_DEG)


def merge_same_event(found: list[RouteAlert]) -> list[RouteAlert]:
    """One entry per stretch of road under the same kind of alert, sorted by where it starts.

    The NWS issues one alert per group of zones, so a long warning arrives as several alerts side by side;
    the dispatcher wants "High Wind Warning, miles 95-130", not three chips. Entries with the same event
    that overlap or are less than 3 miles apart become one (the most severe alert speaks for it).
    """
    merged: list[RouteAlert] = []
    for entry in sorted(found, key=lambda r: (r.alert.event, r.from_mi)):
        last = merged[-1] if merged else None
        if (
            last is not None
            and last.alert.event == entry.alert.event
            and entry.from_mi - last.to_mi <= MERGE_GAP_MI
        ):
            speaker = min((last.alert, entry.alert), key=lambda a: SEVERITIES.index(a.severity))
            merged[-1] = RouteAlert(
                speaker,
                last.from_mi,
                max(last.to_mi, entry.to_mi),
                min(last.eta_from_ts, entry.eta_from_ts),
                max(last.eta_to_ts, entry.eta_to_ts),
            )
        else:
            merged.append(entry)
    ranked = sorted(merged, key=lambda r: (SEVERITIES.index(r.alert.severity), r.from_mi))[:MAX_PER_ROUTE]
    return sorted(ranked, key=lambda r: (r.from_mi, SEVERITIES.index(r.alert.severity), r.alert.event))


def _stretches(alert: Alert, covered: list[tuple[float, int]], total_mi: float) -> list[RouteAlert]:
    stretches: list[RouteAlert] = []
    run: list[tuple[float, int]] = []
    for mile, eta in covered:
        if run and mile - run[-1][0] > MERGE_GAP_MI:
            stretches.append(_stretch(alert, run, total_mi))
            run = []
        run.append((mile, eta))
    if run:
        stretches.append(_stretch(alert, run, total_mi))
    return stretches


def _stretch(alert: Alert, run: list[tuple[float, int]], total_mi: float) -> RouteAlert:
    first, last = run[0], run[-1]
    to_mi = last[0] if last[0] > first[0] else min(first[0] + SAMPLE_STEP_MI, total_mi)
    return RouteAlert(alert, round(first[0], 1), round(to_mi, 1), first[1], last[1])


def zones_needed(alerts: Iterable[Alert]) -> list[str]:
    """Zone ids of the alerts that have no polygon of their own, in the order they are first needed."""
    return list(dict.fromkeys(z for a in alerts if a.shape is None for z in a.zone_ids))


def alert_url(alert: Alert) -> str | None:
    """The forecast office's own text for this kind of alert; None when the office is unknown."""
    if alert.office is None:
        return None
    if not _EVENT.match(alert.event):
        return None
    return f"https://forecast.weather.gov/wwamap/wwatxtget.php?cwa={alert.office}&wwa={quote(alert.event)}"
