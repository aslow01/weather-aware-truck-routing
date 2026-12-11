"""Overpass (OpenStreetMap) adapter: truck-relevant places around a point.

Polite by design: one fixed query shape, a named User-Agent, a throttle shared by every mirror, short
timeouts, one retry, the request deadline, and a cache of six hours (the map changes slowly). A failure
is an error for the caller to show, never a reason to hammer the servers.
"""

from __future__ import annotations

import logging
from typing import Any, NamedTuple, Protocol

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


class OverpassTransport(Protocol):
    def fetch(self, key: StopsKey, deadline: Deadline) -> dict[str, Any]:
        """The raw Overpass JSON body for the search."""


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


class HttpOverpassTransport:
    """GET `/api/interpreter?data=...` on each mirror in turn; the first answer wins.

    With several servers each gets one attempt (a slow or busy server is skipped, not hammered; the next
    server is the retry). With a single server it retries once, like the other upstreams.
    """

    def __init__(
        self,
        user_agent: str,
        clock: Clock,
        urls: tuple[str, ...] = DEFAULT_URLS,
        session: Any | None = None,
    ) -> None:
        throttle = Throttle(1.0, clock)  # one gap for all mirrors: we are one polite client
        self._clock = clock
        self._helpers = [
            HttpHelper(
                service=SERVICE,
                base_url=url,
                user_agent=user_agent,
                timeouts=(3.0, 8.0),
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
        last: ApiError | None = None
        for index, helper in enumerate(self._helpers):
            if index and deadline.remaining() < MIN_MIRROR_REMAINING_S:
                break
            timeout_s = max(3, min(12, int(deadline.remaining()) - 2))
            try:
                _, body = helper.get_json(PATH, {"data": build_query(key, timeout_s)}, deadline)
                return _checked(body)
            except (UpstreamError, UpstreamTimeout) as error:
                last = error
                logger.warning("overpass mirror %d failed (%s)", index + 1, type(error).__name__)
        assert last is not None
        raise last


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
