"""Ports (Protocols), the injectable clock, the request deadline and the HTTP helper.

Adapters turn upstream payloads into the domain's `RawRoute` and `WeatherSeries`.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Protocol

import requests

from ..domain.models import RawRoute, WeatherSeries
from ..errors import UpstreamError, UpstreamTimeout

logger = logging.getLogger(__name__)

Cell = tuple[int, int]  # (ilat, ilon) of a 0.05 degree weather cell


# --- Clock and deadline ---------------------------------------------------------------------------


class Clock(Protocol):
    def now(self) -> datetime:
        """Timezone-aware UTC instant used as "now" by the whole request."""

    def monotonic(self) -> float:
        """Seconds on a monotonic scale, for deadlines and throttles."""

    def sleep(self, seconds: float) -> None: ...


class SystemClock:
    def now(self) -> datetime:
        return datetime.now(UTC)

    def monotonic(self) -> float:
        return time.monotonic()

    def sleep(self, seconds: float) -> None:
        if seconds > 0:
            time.sleep(seconds)


class FrozenClock(SystemClock):
    """Fixture mode: `now()` never moves, real time still drives throttles and deadlines."""

    def __init__(self, moment: datetime) -> None:
        self._moment = moment

    def now(self) -> datetime:
        return self._moment


class Deadline:
    """One per request: `seconds` from creation, measured on the injected clock."""

    MIN_REMAINING_S = 1.0
    DETOUR_MIN_REMAINING_S = 15.0

    def __init__(self, clock: Clock, seconds: float) -> None:
        self._clock = clock
        self._end = clock.monotonic() + seconds

    def remaining(self) -> float:
        return self._end - self._clock.monotonic()

    def timeout_for(self, configured: float, service: str) -> float:
        """`min(configured, remaining - 1 s)`; with less than 1 s left the call is not made."""
        left = self.remaining() - self.MIN_REMAINING_S
        if left <= 0:
            raise UpstreamTimeout(service)
        return min(configured, left)

    def can_retry(self, backoff: float) -> bool:
        return self.remaining() - backoff > self.MIN_REMAINING_S

    def allows_detour(self) -> bool:
        return self.remaining() >= self.DETOUR_MIN_REMAINING_S


# --- Plain data returned by adapters --------------------------------------------------------------


@dataclass(frozen=True)
class RouteResponse:
    routes: tuple[RawRoute, ...]
    snap_m: tuple[float, ...] = field(default=())  # distance of each input point to its snapped road point


class NoSegment(Exception):
    """OSRM could not snap an input point to a road. `indexes` are the input points that failed."""

    def __init__(self, indexes: tuple[int, ...] = ()) -> None:
        super().__init__("no segment")
        self.indexes = indexes


# --- Ports ------------------------------------------------------------------------------------------


class Geocoder(Protocol):
    def geocode(self, location: Any, deadline: Deadline) -> Any | None:
        """Resolve a `LocationInput` to a `Place`, or None when the place does not exist."""


class Router(Protocol):
    def route(
        self, points: Sequence[tuple[float, float]], alternatives: bool, deadline: Deadline
    ) -> RouteResponse:
        """Route through `points` ((lat, lon)). Raises RouteNotFound, NoSegment or an upstream error."""


class WeatherProvider(Protocol):
    source: str  # "open-meteo" or "synthetic"

    def series(self, cells: Iterable[Cell], deadline: Deadline) -> dict[Cell, WeatherSeries]: ...


class StopsProvider(Protocol):
    source: str  # "openstreetmap"

    def around(self, lat: float, lon: float, radius_mi: int, deadline: Deadline) -> list[dict[str, Any]]:
        """Truck-relevant places near the point (no distances yet). Raises an upstream error."""


# --- HTTP helper ------------------------------------------------------------------------------------


class Throttle:
    """Process-wide minimum gap between the starts of two calls."""

    def __init__(self, min_interval: float, clock: Clock) -> None:
        self._min_interval = min_interval
        self._clock = clock
        self._lock = threading.Lock()
        self._last: float | None = None

    def wait(self) -> None:
        with self._lock:
            if self._last is not None:
                gap = self._last + self._min_interval - self._clock.monotonic()
                if gap > 0:
                    self._clock.sleep(gap)
            self._last = self._clock.monotonic()


@dataclass(frozen=True)
class RetryPolicy:
    retries: int  # extra attempts after the first
    backoff_s: tuple[float, ...] = (0.5, 1.5)  # wait before retry n
    retry_after_cap_s: float = 0.0  # honor Retry-After on 429 up to this many seconds (0 = ignore)
    rate_limit_wait_s: float = 0.0  # fixed wait on 429 when no Retry-After applies


class HttpHelper:
    """GET JSON from one fixed host with timeouts, retries, an optional throttle and the request deadline."""

    def __init__(
        self,
        *,
        service: str,
        base_url: str,
        user_agent: str,
        timeouts: tuple[float, float],
        policy: RetryPolicy,
        clock: Clock,
        throttle: Throttle | None = None,
        session: Any | None = None,
    ) -> None:
        self.service = service
        self._base_url = base_url.rstrip("/")
        self._timeouts = timeouts
        self._policy = policy
        self._clock = clock
        self._throttle = throttle
        self._session = session if session is not None else requests.Session()
        self._headers = {"User-Agent": user_agent, "Accept-Language": "en"}

    def get_json(
        self,
        path: str,
        params: dict[str, str] | None,
        deadline: Deadline,
        *,
        accept: tuple[int, ...] = (200,),
    ) -> tuple[int, Any]:
        """Return (status, parsed JSON) for an accepted status; otherwise raise an upstream error."""
        url = self._base_url + path
        where = "/" + path.strip("/").split("/", 1)[0]  # OSRM paths carry coordinates: log the first segment
        attempt = 0
        timed_out = False
        while True:
            if self._throttle is not None:
                self._throttle.wait()
            connect, read = self._timeouts
            read = deadline.timeout_for(read, self.service)
            wait = 0.0
            try:
                response = self._session.get(
                    url,
                    params=params,
                    headers=self._headers,
                    timeout=(min(connect, read), read),
                    allow_redirects=False,
                )
            except requests.Timeout:
                timed_out = True
                logger.warning("upstream %s %s timeout (attempt %d)", self.service, where, attempt + 1)
            except requests.RequestException as exc:
                timed_out = False
                logger.warning(
                    "upstream %s %s %s (attempt %d)", self.service, where, type(exc).__name__, attempt + 1
                )
            else:
                status = response.status_code
                if status in accept:
                    return status, self._parse(response)
                timed_out = False
                # Service, first path segment and status only: never the query string or the upstream
                # body, which can echo the user's places.
                logger.warning(
                    "upstream %s %s status %d (attempt %d)", self.service, where, status, attempt + 1
                )
                if status == 429:
                    wait = self._rate_limit_wait(response, attempt)
                elif status < 500:
                    raise UpstreamError(self.service)
            if attempt >= self._policy.retries:
                raise (UpstreamTimeout if timed_out else UpstreamError)(self.service)
            if not wait:
                backoffs = self._policy.backoff_s
                wait = backoffs[min(attempt, len(backoffs) - 1)] if backoffs else 0.0
            if not deadline.can_retry(wait):
                raise UpstreamTimeout(self.service)
            self._clock.sleep(wait)
            attempt += 1

    def _rate_limit_wait(self, response: Any, attempt: int) -> float:
        policy = self._policy
        if policy.retry_after_cap_s:
            try:
                return min(float(response.headers.get("Retry-After", "")), policy.retry_after_cap_s)
            except (TypeError, ValueError):
                pass
        if policy.rate_limit_wait_s:
            return policy.rate_limit_wait_s
        backoffs = policy.backoff_s
        return backoffs[min(attempt, len(backoffs) - 1)] if backoffs else 0.0

    def _parse(self, response: Any) -> Any:
        try:
            return response.json()
        except ValueError:
            raise UpstreamError(self.service) from None
