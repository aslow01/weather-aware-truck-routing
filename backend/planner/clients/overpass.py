"""Overpass (OpenStreetMap) adapter: truck-relevant places around a point.

Polite by design: one fixed query shape, a named User-Agent, a throttle shared by every mirror, short
timeouts, one retry, the request deadline, and a cache of six hours (the map changes slowly). A failure
is an error for the caller to show, never a reason to hammer the servers.
"""

from __future__ import annotations

import logging
import math
from collections.abc import Callable, Sequence
from typing import Any, NamedTuple, Protocol

from ..domain.passes import PASS_RADIUS_M, match_names, parse_passes
from ..domain.stops import parse_overpass
from ..domain.units import METERS_PER_MILE
from ..errors import ApiError, UpstreamError, UpstreamTimeout
from . import cache as wtr_cache
from .base import Clock, Deadline, HttpHelper, RetryPolicy, Throttle

logger = logging.getLogger(__name__)

SERVICE = "stops"
PATH = "/api/interpreter"
DEFAULT_URLS = (
    "https://overpass-api.de",
    "https://overpass.openstreetmap.fr",
    "https://maps.mail.ru/osm/tools/overpass",
)
SLACK_MI = 0.1  # the query is centered on a rounded point: ask a little farther, filter exactly later
MAX_ELEMENTS = 200
METERS_PER_DEGREE = 111_320.0
MIN_MIRROR_REMAINING_S = 4.0  # do not start another server with less time than this


class StopsKey(NamedTuple):
    """What identifies one search: the center rounded to 3 decimals (about 110 m) and the radius."""

    lat: float
    lon: float
    radius_mi: int

    @property
    def text(self) -> str:
        return f"{self.lat:.3f},{self.lon:.3f},{self.radius_mi}"


def make_key(lat: float, lon: float, radius_mi: int) -> StopsKey:
    return StopsKey(round(lat, 3) + 0.0, round(lon, 3) + 0.0, radius_mi)  # "+ 0.0" turns -0.0 into 0.0


class PassKey(NamedTuple):
    """One search for the named passes near a set of high points (each rounded to 3 decimals, sorted)."""

    points: tuple[tuple[float, float], ...]

    @property
    def text(self) -> str:
        return "passes:" + ";".join(f"{lat:.3f},{lon:.3f}" for lat, lon in self.points)


def make_pass_key(points: Sequence[tuple[float, float]]) -> PassKey:
    return PassKey(tuple(sorted({(round(lat, 3) + 0.0, round(lon, 3) + 0.0) for lat, lon in points})))


class OverpassTransport(Protocol):
    def fetch(self, key: StopsKey, deadline: Deadline) -> dict[str, Any]:
        """The raw Overpass JSON body for the search."""

    def fetch_passes(self, key: PassKey, deadline: Deadline) -> dict[str, Any]:
        """The raw Overpass JSON body for the named passes near the key's points."""


def build_query(key: StopsKey, timeout_s: int) -> str:
    """Overpass QL for fuel, rest and parking places that say trucks fit, within the radius of the center."""
    meters = round((key.radius_mi + SLACK_MI) * METERS_PER_MILE)
    around = f"(around:{meters},{key.lat:.3f},{key.lon:.3f})"
    parts = (
        f'nwr["amenity"="truck_stop"]{around};',
        f'nwr["highway"="services"]{around};',
        f'nwr["highway"="rest_area"]{around};',
        f'nwr["amenity"="fuel"]["hgv"~"^(yes|designated)$"]{around};',
        f'nwr["amenity"="fuel"]["fuel:HGV_diesel"="yes"]{around};',
        f'nwr["amenity"="parking"]["hgv"~"^(yes|designated)$"]{around};',
        f'nwr["amenity"="parking"]["capacity:hgv"]{around};',
    )
    return f"[out:json][timeout:{timeout_s}];({''.join(parts)});out center tags {MAX_ELEMENTS};"


def build_pass_query(key: PassKey, timeout_s: int) -> str:
    """Overpass QL for named mountain passes and saddles in a box of about 5 km around each point.

    A bounding box uses the spatial index and answers in about a second; `around` filters by tag first and
    can take ten times longer on the public servers. The exact distance is checked afterwards.
    """
    half_lat = PASS_RADIUS_M / METERS_PER_DEGREE
    parts = []
    for lat, lon in key.points:
        half_lon = half_lat / max(math.cos(math.radians(lat)), 0.01)
        box = f"({lat - half_lat:.4f},{lon - half_lon:.4f},{lat + half_lat:.4f},{lon + half_lon:.4f})"
        parts.append(f'node["mountain_pass"="yes"]["name"]{box};')
        parts.append(f'node["natural"="saddle"]["name"]{box};')
    return f"[out:json][timeout:{timeout_s}];({''.join(parts)});out tags center {MAX_ELEMENTS};"


PENALTY_S = 300.0  # how long a mirror that just failed waits behind the others


class HttpOverpassTransport:
    """GET `/api/interpreter?data=...` on each mirror in turn; the first answer wins.

    With several servers each gets one attempt (a slow or busy server is skipped, not hammered; the next
    server is the retry). With a single server it retries once, like the other upstreams. A server that
    just failed goes to the back of the line for `PENALTY_S`, so a down mirror does not cost every search
    its connect timeout again (the pass names have only a couple of seconds to arrive).
    """

    def __init__(
        self,
        user_agent: str,
        clock: Clock,
        urls: tuple[str, ...] = DEFAULT_URLS,
        session: Any | None = None,
        timeouts: tuple[float, float] = (3.0, 8.0),
    ) -> None:
        throttle = Throttle(1.0, clock)  # one gap for all mirrors: we are one polite client
        self._clock = clock
        self._failed_at: dict[int, float] = {}  # mirror index -> monotonic time of its last failure
        self._helpers = [
            HttpHelper(
                service=SERVICE,
                base_url=url,
                user_agent=user_agent,
                timeouts=timeouts,
                policy=RetryPolicy(
                    retries=1 if len(urls) == 1 else 0,
                    backoff_s=(1.0,),
                    retry_after_cap_s=4.0,
                    rate_limit_wait_s=2.0,
                ),
                clock=clock,
                throttle=throttle,
                session=session,
            )
            for url in urls
        ]

    def fetch(self, key: StopsKey, deadline: Deadline) -> dict[str, Any]:
        return self._first_answer(lambda timeout_s: build_query(key, timeout_s), deadline)

    def fetch_passes(self, key: PassKey, deadline: Deadline) -> dict[str, Any]:
        return self._first_answer(lambda timeout_s: build_pass_query(key, timeout_s), deadline)

    def _first_answer(self, query: Callable[[int], str], deadline: Deadline) -> dict[str, Any]:
        last: ApiError | None = None
        for position, index in enumerate(self._order()):
            helper = self._helpers[index]
            if position and deadline.remaining() < MIN_MIRROR_REMAINING_S:
                break
            timeout_s = max(3, min(12, int(deadline.remaining()) - 2))
            attempt = deadline
            if position < len(self._helpers) - 1:
                # A server that hangs may not eat the time the next one needs to answer.
                left = deadline.remaining()
                attempt = Deadline(self._clock, max(left - MIN_MIRROR_REMAINING_S, left / 2))
            try:
                _, body = helper.get_json(PATH, {"data": query(timeout_s)}, attempt)
                return _checked(body)
            except (UpstreamError, UpstreamTimeout) as error:
                last = error
                self._failed_at[index] = self._clock.monotonic()
                logger.warning("overpass mirror %d failed (%s)", index + 1, type(error).__name__)
        assert last is not None
        raise last

    def _order(self) -> list[int]:
        """Mirror indexes, those that have not failed in the last `PENALTY_S` first (otherwise in order)."""
        now = self._clock.monotonic()
        recent = {i for i, at in self._failed_at.items() if now - at < PENALTY_S}
        # Those that failed come last, the one that failed longest ago first: all down means a rotation.
        return [i for i in range(len(self._helpers)) if i not in recent] + sorted(
            recent, key=lambda i: self._failed_at[i]
        )


def _checked(body: Any) -> dict[str, Any]:
    """Overpass answers 200 with a `remark` when the server gave up: that is a failure, not "no places"."""
    if not isinstance(body, dict) or not isinstance(body.get("elements"), list):
        raise UpstreamError(SERVICE)  # for example a ban notice {"error": ...}: try the next server
    remark = body.get("remark")
    if isinstance(remark, str) and remark:
        raise (UpstreamTimeout if "timed out" in remark.lower() else UpstreamError)(SERVICE)
    return body


class CachedStopsProvider:
    """Candidates around a point, cached by (rounded center, radius) for six hours, including "none"."""

    source = "openstreetmap"

    def __init__(self, transport: OverpassTransport, mode: str) -> None:
        self._transport = transport
        self._mode = mode

    def around(self, lat: float, lon: float, radius_mi: int, deadline: Deadline) -> list[dict[str, Any]]:
        key = make_key(lat, lon, radius_mi)
        cache_key = wtr_cache.stops_key(self._mode, key.text)
        cached = wtr_cache.cache_get(cache_key)
        if isinstance(cached, list):
            return cached
        body = self._transport.fetch(key, deadline)
        try:
            found = parse_overpass(body)
        except ValueError:
            raise UpstreamError(SERVICE) from None
        wtr_cache.cache_set(cache_key, found, wtr_cache.TTL_STOPS_S)
        return found


class CachedPassNames:
    """Names of the passes near each high point: one search for all of them, cached a day (even "none")."""

    def __init__(self, transport: OverpassTransport, mode: str) -> None:
        self._transport = transport
        self._mode = mode

    def names(
        self, points: Sequence[tuple[float, float]], deadline: Deadline
    ) -> dict[tuple[float, float], str]:
        key = make_pass_key(points)
        if not key.points:
            return {}
        cache_key = wtr_cache.passes_key(self._mode, key.text)
        passes = wtr_cache.cache_get(cache_key)
        if not isinstance(passes, list):
            body = self._transport.fetch_passes(key, deadline)
            try:
                passes = parse_passes(body)
            except ValueError:
                raise UpstreamError(SERVICE) from None
            wtr_cache.cache_set(cache_key, passes, wtr_cache.TTL_PASSES_S)
        return match_names(key.points, passes)
