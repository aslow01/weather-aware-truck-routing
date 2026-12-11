"""OpenRouteService adapter: heavy goods vehicle routing, used only when `WTR_ORS_API_KEY` is set.

The public OSRM server has a car profile only. OpenRouteService's `driving-hgv` profile keeps a truck off
roads that forbid it and can return alternative routes in the same call. It needs a free API key (sent in the
`Authorization` header; never logged, never in a URL) and has a daily quota, so it is an upgrade with a net
under it: `HgvRouter` answers with OSRM, within the same request, whenever it cannot answer.

The adapter maps an ORS GeoJSON answer to the same `RawRoute` the OSRM adapter makes:

* geometry: the LineString, `(lon, lat)` -> `(lat, lon)`;
* per-segment distance: the haversine length of each segment scaled to ORS's own total;
* per-segment time: each step's duration shared among the segments of its `way_points` range in proportion
  to their length (ORS gives no per-segment annotation);
* road references: ORS names a step after the road's name, so a name such as "Interstate 90" or
  "US Highway 2" becomes the reference "I 90" or "US 2" (a name that is no highway stays a name).
"""

from __future__ import annotations

import logging
import math
import re
import threading
from collections.abc import Sequence
from typing import Any

from ..domain.geometry import haversine_mi
from ..domain.models import RawRoute, RoadStep
from ..domain.units import METERS_PER_MILE
from ..errors import ApiError, RouteNotFound, UpstreamError
from .base import Clock, Deadline, HttpHelper, NoSegment, RetryPolicy, RouteResponse
from .osrm import OsrmRouter

logger = logging.getLogger(__name__)

SERVICE = "routing"
BASE_URL = "https://api.openrouteservice.org"
PROFILE_PATH = "/v2/directions/driving-hgv/geojson"
TARGET_COUNT = 3
SHARE_FACTOR = 0.6  # an alternative may share at most 60% of its roads with another
WEIGHT_FACTOR = 1.4  # and cost at most 40% more than the best route
# The public service refuses alternatives for long trips (its limit is 100 km between the two points); do not
# ask when the straight line is already near it, ask for the one best route instead.
ALTERNATIVES_MAX_STRAIGHT_MI = 50.0
CODE_ALTERNATIVES_TOO_LONG = 2004
CODE_NO_ROUTE = 2009
CODE_NO_ROAD_NEAR = 2010
DOWN_FOR_S = 120.0  # after a failure, the next two minutes go straight to OSRM
_COORDINATE_INDEX = re.compile(r"coordinate (\d+)")
_INTERSTATE = re.compile(r"^(?:Interstate|I)[ -]?(\d{1,3}[A-Z]?)\b", re.IGNORECASE)
_US_ROUTE = re.compile(r"^(?:US|U\.S\.)(?: Highway| Route| Hwy)?[ -]?(\d{1,3}[A-Z]?)\b", re.IGNORECASE)
_NOT_NUMBERED = r"(?!.*\b(?:County|Co\.|Forest|Farm|Ranch|Business|Bypass)\b)"
_STATE_WORDS = r"(?:State (?:Route|Highway|Hwy)|SR|SH|Route|Highway)"
_STATE_ROUTE = re.compile(
    rf"^{_NOT_NUMBERED}(?:[A-Za-z. ]+ )?{_STATE_WORDS} ?[ -]?(\d{{1,4}}[A-Z]?)\b", re.IGNORECASE
)


def reference_of(name: str) -> str:
    """The road reference a step name stands for ("Interstate 90" -> "I 90"), or "" when it is not one."""
    text = name.strip()
    if match := _INTERSTATE.match(text):
        return f"I {match.group(1).upper()}"
    if match := _US_ROUTE.match(text):
        return f"US {match.group(1).upper()}"
    if match := _STATE_ROUTE.match(text):
        return f"SR {match.group(1).upper()}"
    return ""


def build_body(points: Sequence[tuple[float, float]], alternatives: bool) -> dict[str, Any]:
    body: dict[str, Any] = {
        "coordinates": [[round(lon, 5), round(lat, 5)] for lat, lon in points],
        "instructions": True,
        "instructions_format": "text",
        "language": "en",
        "units": "m",
        "geometry_simplify": False,
        "preference": "recommended",
    }
    if alternatives and len(points) == 2 and _straight_mi(points) <= ALTERNATIVES_MAX_STRAIGHT_MI:
        body["alternative_routes"] = {
            "target_count": TARGET_COUNT,
            "share_factor": SHARE_FACTOR,
            "weight_factor": WEIGHT_FACTOR,
        }
    return body


def _straight_mi(points: Sequence[tuple[float, float]]) -> float:
    return haversine_mi(points[0][0], points[0][1], points[-1][0], points[-1][1])


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        return None
    return float(value)


class OrsRouter:
    """The `Router` port on top of OpenRouteService's heavy goods vehicle profile."""

    engine = "ors"
    # No 1-request-a-second rule here (40 a minute on the free plan): detours may go out together.
    detour_parallelism = 3

    def __init__(
        self,
        user_agent: str,
        api_key: str,
        clock: Clock,
        base_url: str = BASE_URL,
        session: Any | None = None,
    ) -> None:
        self._key = api_key
        self._http = HttpHelper(
            service=SERVICE,
            base_url=base_url,
            user_agent=user_agent,
            timeouts=(3.0, 8.0),
            policy=RetryPolicy(retries=0),  # a failure goes to OSRM at once, not to a second try
            clock=clock,
            session=session,
        )

    def route(
        self, points: Sequence[tuple[float, float]], alternatives: bool, deadline: Deadline
    ) -> RouteResponse:
        body = build_body(points, alternatives)
        status, answer = self._post(body, deadline)
        if status == 400 and _code_of(answer) == CODE_ALTERNATIVES_TOO_LONG and "alternative_routes" in body:
            # Too long for alternatives after all: ask again for the best route alone.
            alone = {key: value for key, value in body.items() if key != "alternative_routes"}
            status, answer = self._post(alone, deadline)
        if status != 200:
            raise _error_for(status, answer)
        return parse_response(answer)

    def _post(self, body: dict[str, Any], deadline: Deadline) -> tuple[int, Any]:
        # The key goes in the header the service asks for and nowhere else.
        return self._http.get_json(
            PROFILE_PATH,
            None,
            deadline,
            accept=(200, 400, 404),
            body=body,
            headers={"Authorization": self._key, "Accept": "application/geo+json"},
        )


def _code_of(answer: Any) -> int | None:
    error = answer.get("error") if isinstance(answer, dict) else None
    code = error.get("code") if isinstance(error, dict) else None
    return code if isinstance(code, int) and not isinstance(code, bool) else None


def _error_for(status: int, answer: Any) -> Exception:
    """ORS error answers as the errors the planner already knows."""
    code = _code_of(answer)
    error = answer.get("error") if isinstance(answer, dict) else None
    message = str(error.get("message", "")) if isinstance(error, dict) else ""
    if status == 404 and code == CODE_NO_ROAD_NEAR:
        return NoSegment(tuple(int(m) for m in _COORDINATE_INDEX.findall(message)))
    if status == 404 and code == CODE_NO_ROUTE:
        return RouteNotFound()
    return UpstreamError(SERVICE)


def parse_response(answer: Any) -> RouteResponse:
    try:
        routes = tuple(_parse_feature(f) for f in answer["features"])
    except (KeyError, TypeError, ValueError, IndexError, AttributeError):
        raise UpstreamError(SERVICE) from None
    if not routes:
        raise RouteNotFound()
    return RouteResponse(routes=routes, snap_m=(), engine="ors")


def _parse_feature(feature: dict[str, Any]) -> RawRoute:
    line = feature["geometry"]["coordinates"]
    if len(line) < 2:
        raise RouteNotFound()
    coords = tuple((float(c[1]), float(c[0])) for c in line)
    properties = feature["properties"]
    summary = properties["summary"]
    distance_m, duration_s = float(summary["distance"]), float(summary["duration"])
    if not (math.isfinite(distance_m) and math.isfinite(duration_s)) or distance_m <= 0:
        raise ValueError("bad total")
    lengths = [haversine_mi(*a, *b) * METERS_PER_MILE for a, b in zip(coords, coords[1:], strict=False)]
    walked = sum(lengths)
    scale = distance_m / walked if walked > 0 else 0.0
    seg_dist = [length * scale for length in lengths]
    steps_raw = [
        step
        for segment in properties.get("segments", [])
        for step in segment.get("steps", [])
        if isinstance(step, dict)
    ]
    seg_dur = _spread_durations(steps_raw, seg_dist, duration_s)
    steps = tuple(_road_step(step) for step in steps_raw if _number(step.get("distance")) is not None)
    return RawRoute(
        coords=coords,
        distance_m=distance_m,
        duration_s=duration_s,
        seg_dist_m=tuple(seg_dist),
        seg_dur_s=None if seg_dur is None else tuple(seg_dur),
        summaries=(),
        steps=steps,
    )


def _spread_durations(
    steps: list[dict[str, Any]], seg_dist: list[float], total_s: float
) -> list[float] | None:
    """Each step's time shared among its segments by length; None when the steps do not cover the line."""
    seg_dur = [0.0] * len(seg_dist)
    covered = 0
    for step in steps:
        span, seconds = step.get("way_points"), _number(step.get("duration"))
        if not (isinstance(span, list) and len(span) == 2) or seconds is None or seconds < 0:
            return None
        first, last = int(span[0]), int(span[1])
        if not 0 <= first <= last <= len(seg_dist):
            return None
        if last == first:
            continue  # a maneuver at a point: no segment of its own
        length = sum(seg_dist[first:last])
        for k in range(first, last):
            seg_dur[k] += seconds * (seg_dist[k] / length if length > 0 else 1 / (last - first))
        covered += last - first
    if covered != len(seg_dist) or not math.isclose(sum(seg_dur), total_s, rel_tol=0.02, abs_tol=5.0):
        return None
    return seg_dur


def _road_step(step: dict[str, Any]) -> RoadStep:
    raw = step.get("name")
    name = raw.strip() if isinstance(raw, str) and raw.strip() != "-" else ""
    return RoadStep(ref=reference_of(name), name=name[:80], distance_m=float(step["distance"]))


class HgvRouter:
    """OpenRouteService first, OSRM when it cannot answer; both are asked for within the one request.

    After a failure (quota, outage, a bad key) OpenRouteService is left alone for two minutes, so a plan does
    not wait on a service that is not answering.
    """

    preferred_engine = "ors"

    def __init__(self, ors: OrsRouter, osrm: OsrmRouter, clock: Clock) -> None:
        self._ors = ors
        self._osrm = osrm
        self._clock = clock
        self._lock = threading.Lock()
        self._down_until = 0.0

    def for_engine(self, engine: str) -> Any:
        return self._ors if engine == "ors" else self._osrm

    def route(
        self, points: Sequence[tuple[float, float]], alternatives: bool, deadline: Deadline
    ) -> RouteResponse:
        if self._clock.monotonic() >= self._down_until:
            try:
                return self._ors.route(points, alternatives, deadline)
            except (RouteNotFound, NoSegment):
                pass  # no road for a truck there (or none at all): OSRM says which
            except ApiError as error:
                logger.warning("heavy-vehicle routing unavailable (%s); using OSRM", error.code)
                with self._lock:
                    self._down_until = self._clock.monotonic() + DOWN_FOR_S
        return self._osrm.route(points, alternatives, deadline)
