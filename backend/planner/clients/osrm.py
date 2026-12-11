"""OSRM router adapter: URL from validated floats, parsing of legs and annotations."""

from __future__ import annotations

import json
import math
import re
import zlib
from collections.abc import Sequence
from typing import Any, Protocol

from ..domain.models import RoadStep
from ..errors import RouteNotFound, UpstreamError
from . import cache as wtr_cache
from .base import Clock, Deadline, HttpHelper, NoSegment, RawRoute, RetryPolicy, RouteResponse, Throttle

SERVICE = "routing"
BASE_URL = "https://router.project-osrm.org"
_COORDINATE_INDEX = re.compile(r"coordinate (\d+)")


class OsrmTransport(Protocol):
    def fetch(self, path: str, params: dict[str, str], deadline: Deadline) -> dict[str, Any]:
        """Raw OSRM JSON body for the request."""


class HttpOsrmTransport:
    def __init__(
        self,
        user_agent: str,
        clock: Clock,
        session: Any | None = None,
        base_url: str = BASE_URL,
        min_interval_s: float = 1.0,
    ) -> None:
        self.min_interval_s = min_interval_s
        self._http = HttpHelper(
            service=SERVICE,
            base_url=base_url,
            user_agent=user_agent,
            timeouts=(4.0, 20.0),
            policy=RetryPolicy(retries=1, backoff_s=(0.5,), rate_limit_wait_s=2.0),
            clock=clock,
            throttle=Throttle(min_interval_s, clock) if min_interval_s > 0 else None,
            session=session,
        )

    def fetch(self, path: str, params: dict[str, str], deadline: Deadline) -> dict[str, Any]:
        # OSRM answers NoRoute and NoSegment with HTTP 400 and a JSON body; both are results, not outages.
        _, body = self._http.get_json(path, params, deadline, accept=(200, 400))
        if not isinstance(body, dict):
            raise UpstreamError(SERVICE)
        return trim_steps(body)


_STEP_KEYS = ("name", "ref", "distance", "duration", "mode")


def trim_steps(body: dict[str, Any]) -> dict[str, Any]:
    """A copy of an OSRM body whose steps keep only name, ref, length, time and mode.

    `steps=true` also returns the geometry, the lanes and every intersection of each step: about a megabyte
    for one route, of which the app needs a few bytes. Trimming here keeps the cache and the recorded
    fixtures small.
    """
    routes = body.get("routes")
    if not isinstance(routes, list):
        return body
    slim_routes = []
    for route in routes:
        legs = route.get("legs") if isinstance(route, dict) else None
        if not isinstance(legs, list):
            slim_routes.append(route)
            continue
        slim_legs = []
        for leg in legs:
            steps = leg.get("steps") if isinstance(leg, dict) else None
            if isinstance(steps, list):
                leg = {
                    **leg,
                    "steps": [
                        {k: step[k] for k in _STEP_KEYS if k in step}
                        for step in steps
                        if isinstance(step, dict)
                    ],
                }
            slim_legs.append(leg)
        slim_routes.append({**route, "legs": slim_legs})
    return {**body, "routes": slim_routes}


def build_request(points: Sequence[tuple[float, float]], alternatives: bool) -> tuple[str, dict[str, str]]:
    coordinates = ";".join(f"{lon:.5f},{lat:.5f}" for lat, lon in points)
    params = {
        "alternatives": "3" if alternatives else "false",
        "overview": "full",
        "geometries": "geojson",
        "steps": "true",
        "annotations": "distance,duration",
    }
    return f"/route/v1/driving/{coordinates}", params


class OsrmRouter:
    def __init__(self, transport: OsrmTransport, mode: str) -> None:
        self._transport = transport
        self._mode = mode

    @property
    def detour_parallelism(self) -> int:
        """Detours go out together only on a server that is not held to a request a second (your own)."""
        gap = getattr(self._transport, "min_interval_s", 1.0)
        return 3 if gap <= 0.2 else 1

    def route(
        self, points: Sequence[tuple[float, float]], alternatives: bool, deadline: Deadline
    ) -> RouteResponse:
        path, params = build_request(points, alternatives)
        key = wtr_cache.osrm_key(self._mode, path, params)
        blob = wtr_cache.cache_get(key)
        body: dict[str, Any] | None = None
        if isinstance(blob, bytes):
            try:
                body = json.loads(zlib.decompress(blob))
            except (zlib.error, ValueError):
                body = None
        if body is None:
            body = self._transport.fetch(path, params, deadline)
            if body.get("code") == "Ok":
                wtr_cache.cache_set(
                    key,
                    zlib.compress(json.dumps(body, separators=(",", ":")).encode(), 1),
                    wtr_cache.TTL_OSRM_S,
                )
        return parse_response(body)


def _finite(values: Any) -> bool:
    return all(isinstance(v, int | float) and not isinstance(v, bool) and math.isfinite(v) for v in values)


def parse_response(body: dict[str, Any]) -> RouteResponse:
    code = body.get("code")
    if code == "NoRoute":
        raise RouteNotFound()
    if code == "InvalidUrl":
        # OSRM refuses some coordinates outright (for example 0,0): a bad place, not an outage.
        raise NoSegment(())
    if code == "NoSegment":
        raise NoSegment(tuple(int(m) for m in _COORDINATE_INDEX.findall(str(body.get("message", "")))))
    if code != "Ok":
        raise UpstreamError(SERVICE)
    try:
        routes = tuple(_parse_route(r) for r in body["routes"])
        snap = tuple(float(w["distance"]) for w in body.get("waypoints", []))
    except (KeyError, TypeError, ValueError, IndexError):
        raise UpstreamError(SERVICE) from None
    if not routes:
        raise RouteNotFound()
    return RouteResponse(routes=routes, snap_m=snap)


def _parse_route(raw: dict[str, Any]) -> RawRoute:
    coordinates = raw["geometry"]["coordinates"]
    if len(coordinates) < 2:
        raise RouteNotFound()
    coords = tuple((float(lat), float(lon)) for lon, lat in coordinates)
    distance_m, duration_s = float(raw["distance"]), float(raw["duration"])
    if not (math.isfinite(distance_m) and math.isfinite(duration_s)):
        raise ValueError("non-finite total")
    seg_dist: list[float] = []
    seg_dur: list[float] = []
    summaries: list[str] = []
    steps: list[RoadStep] = []
    usable = True
    for leg in raw["legs"]:
        summaries.extend(part for part in str(leg.get("summary", "")).split(", ") if part)
        steps.extend(_parse_steps(leg.get("steps")))
        annotation = leg.get("annotation") or {}
        d, t = annotation.get("distance"), annotation.get("duration")
        if not isinstance(d, list) or not isinstance(t, list):
            usable = False
            continue
        seg_dist.extend(d)
        seg_dur.extend(t)
    usable = (
        usable
        and len(seg_dist) == len(coords) - 1
        and len(seg_dur) == len(coords) - 1
        and _finite(seg_dist)
        and _finite(seg_dur)
        and min(seg_dist + seg_dur, default=0) >= 0
    )
    return RawRoute(
        coords=coords,
        distance_m=distance_m,
        duration_s=duration_s,
        seg_dist_m=tuple(float(v) for v in seg_dist) if usable else None,
        seg_dur_s=tuple(float(v) for v in seg_dur) if usable else None,
        summaries=tuple(summaries),
        steps=tuple(steps),
    )


def _parse_steps(raw_steps: Any) -> list[RoadStep]:
    """Road reference, name and length of each step; a malformed step is skipped, never an error."""
    if not isinstance(raw_steps, list):
        return []
    steps = []
    for item in raw_steps:
        if not isinstance(item, dict):
            continue
        distance = item.get("distance")
        if isinstance(distance, bool) or not isinstance(distance, int | float) or not math.isfinite(distance):
            continue
        if distance < 0:
            continue
        ref, name = item.get("ref"), item.get("name")
        steps.append(
            RoadStep(
                ref=ref.strip()[:60] if isinstance(ref, str) else "",
                name=name.strip()[:80] if isinstance(name, str) else "",
                distance_m=float(distance),
            )
        )
    return steps
