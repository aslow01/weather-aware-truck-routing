"""Which US states a route crosses, and where to read each state's road conditions.

The outlines in `planner/data/us_states.json` are coarse (US Census cartographic boundaries, public domain,
simplified to about 3 km by `scripts/build_us_states.py`): good enough to name the states a road passes
through, not to survey a border. The road-information table lists each state's official traveler site (a "511"
site or the transportation department's page) so the app can send the driver to the source for closures and
chain laws, which it does not check itself.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import dataclass
from functools import cache
from pathlib import Path

from .geometry import locate
from .models import RouteGeometry

DATA_FILE = Path(__file__).resolve().parent.parent / "data" / "us_states.json"
STEP_MI = 3.0

# State -> its traveler-information site (closures, chain laws, cameras).
ROAD_INFO_URL: dict[str, str] = {
    "AL": "https://algotraffic.com",
    "AK": "https://511.alaska.gov",
    "AZ": "https://az511.gov",
    "AR": "https://www.idrivearkansas.com",
    "CA": "https://quickmap.dot.ca.gov",
    "CO": "https://www.cotrip.org",
    "CT": "https://www.ctroads.org",
    "DE": "https://deldot.gov/Traffic/",
    "DC": "https://ddot.dc.gov",
    "FL": "https://fl511.com",
    "GA": "https://511ga.org",
    "HI": "https://hidot.hawaii.gov/highways/",
    "ID": "https://511.idaho.gov",
    "IL": "https://www.gettingaroundillinois.com",
    "IN": "https://511in.org",
    "IA": "https://511ia.org",
    "KS": "https://www.kandrive.gov",
    "KY": "https://goky.ky.gov",
    "LA": "https://511la.org",
    "ME": "https://newengland511.org",
    "MD": "https://chart.maryland.gov",
    "MA": "https://mass511.com",
    "MI": "https://mdotjboss.state.mi.us/MiDrive/",
    "MN": "https://511mn.org",
    "MS": "https://www.mdottraffic.com",
    "MO": "https://traveler.modot.org",
    "MT": "https://www.mdt.mt.gov/travinfo/",
    "NE": "https://511.nebraska.gov",
    "NV": "https://www.nvroads.com",
    "NH": "https://newengland511.org",
    "NJ": "https://511nj.org",
    "NM": "https://www.nmroads.com",
    "NY": "https://511ny.org",
    "NC": "https://drivenc.gov",
    "ND": "https://travel.dot.nd.gov",
    "OH": "https://www.ohgo.com",
    "OK": "https://www.okroads.org",
    "OR": "https://tripcheck.com",
    "PA": "https://www.511pa.com",
    "RI": "https://www.dot.ri.gov/travel/",
    "SC": "https://511sc.org",
    "SD": "https://www.sd511.org",
    "TN": "https://smartway.tn.gov",
    "TX": "https://drivetexas.org",
    "UT": "https://www.udottraffic.utah.gov",
    "VT": "https://newengland511.org",
    "VA": "https://511virginia.org",
    "WA": "https://wsdot.com/travel/real-time/map/",
    "WV": "https://wv511.org",
    "WI": "https://511wi.gov",
    "WY": "https://www.wyoroad.info",
}


@dataclass(frozen=True)
class StateSpan:
    """A stretch of one route inside one state, in miles from the origin."""

    code: str
    name: str
    from_mi: float
    to_mi: float
    road_info_url: str


@dataclass(frozen=True)
class _Outline:
    code: str
    name: str
    rings: tuple[tuple[tuple[float, float], ...], ...]  # (lon, lat) vertices
    bbox: tuple[float, float, float, float]  # min_lon, min_lat, max_lon, max_lat


@cache
def _outlines() -> tuple[_Outline, ...]:
    raw = json.loads(DATA_FILE.read_text(encoding="utf-8"))
    outlines = []
    for code, entry in sorted(raw.items()):
        rings = tuple(tuple((p[0], p[1]) for p in ring) for ring in entry["rings"])
        xs = [p[0] for ring in rings for p in ring]
        ys = [p[1] for ring in rings for p in ring]
        outlines.append(_Outline(code, entry["name"], rings, (min(xs), min(ys), max(xs), max(ys))))
    return tuple(outlines)


def _inside(ring: Sequence[tuple[float, float]], lon: float, lat: float) -> bool:
    """Ray casting: is (lon, lat) inside the ring?"""
    inside = False
    x1, y1 = ring[-1]
    for x2, y2 in ring:
        if (y2 > lat) != (y1 > lat) and lon < (x1 - x2) * (lat - y2) / (y1 - y2) + x2:
            inside = not inside
        x1, y1 = x2, y2
    return inside


def state_at(lat: float, lon: float) -> str | None:
    """The state code of a point, or None outside the table (Canada, the sea)."""
    for outline in _outlines():
        min_lon, min_lat, max_lon, max_lat = outline.bbox
        if not (min_lon <= lon <= max_lon and min_lat <= lat <= max_lat):
            continue
        if any(_inside(ring, lon, lat) for ring in outline.rings):
            return outline.code
    return None


def state_name(code: str) -> str:
    return next(o.name for o in _outlines() if o.code == code)


def states_along(route: RouteGeometry) -> list[StateSpan]:
    """The states of a route in driving order, each with the miles where the road is inside it.

    One sample every 3 miles; a state seen at a single sample counts, and a stretch outside the table
    (Canada) is skipped, so the spans are the US part of the road.
    """
    total = route.distance_mi
    miles = []
    k = 0
    while k * STEP_MI < total:
        miles.append(k * STEP_MI)
        k += 1
    miles.append(total)
    seen: list[tuple[float, str | None]] = []
    for mile in miles:
        lat, lon, _, _ = locate(route.coords, route.cum_mi, mile)
        seen.append((mile, state_at(lat, lon)))
    spans: list[StateSpan] = []
    for i, (mile, code) in enumerate(seen):
        if code is None:
            continue
        start = 0.0 if i == 0 else (seen[i - 1][0] + mile) / 2
        end = total if i == len(seen) - 1 else (mile + seen[i + 1][0]) / 2
        last = spans[-1] if spans else None
        if last is not None and last.code == code and abs(last.to_mi - start) < 1e-9:
            spans[-1] = StateSpan(code, last.name, last.from_mi, end, last.road_info_url)
        else:
            spans.append(StateSpan(code, state_name(code), start, end, ROAD_INFO_URL.get(code, "")))
    return spans


def distinct_states(spans: Sequence[StateSpan]) -> list[str]:
    """State codes in order of first appearance."""
    return list(dict.fromkeys(span.code for span in spans))
