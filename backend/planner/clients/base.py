"""Ports (Protocols), the injectable clock, the request deadline and the HTTP helper.

Adapters turn upstream payloads into the domain's `RawRoute` and `WeatherSeries`.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, NamedTuple, Protocol

import requests

from ..domain.models import RawRoute, WeatherSeries
from ..errors import UpstreamError, UpstreamLimited, UpstreamTimeout

logger = logging.getLogger(__name__)

MAX_BODY_BYTES = 8_000_000  # the biggest answer read (the NWS can send several MB on a winter day)

Cell = tuple[int, int]  # (ilat, ilon) of a 0.05 degree weather cell (heatmap)

NO_ELEVATION = -32768  # `Spot.elev_m` when the road elevation is not known


class Spot(NamedTuple):
    """A forecast point of the plan: a 0.01 degree cell (about 1 km) and the road elevation in metres.

    Plans read the forecast where the road is, not at the centre of a 0.05 degree cell: in the mountains a
    valley cell can sit 300 m below the pass it is supposed to describe. The elevation (rounded to 10 m)
    goes to the provider so that temperature and the grid point follow the road.
    """

    ilat: int
    ilon: int
    elev_m: int = NO_ELEVATION


@dataclass(frozen=True)
class WeatherRun:
    """The newest forecast run of the model behind the series (unix seconds, UTC)."""

    init_ts: int  # when the model run started
    available_ts: int | None = None  # when its data became available
    end_ts: int | None = None  # the last hour the run covers, when the provider says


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
    engine: str = "osrm"  # which router answered: `osrm` (car profile) or `ors` (heavy goods vehicle)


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

    def series(self, cells: Iterable[Cell], deadline: Deadline) -> dict[Cell, WeatherSeries]:
        """Wind, rain and snow for 0.05 degree cells (the heatmap)."""

    def spot_series(self, spots: Iterable[Spot], deadline: Deadline) -> dict[Spot, WeatherSeries]:
        """Every variable of the plan for forecast spots (0.01 degrees, road elevation)."""

    def run_info(self, deadline: Deadline) -> WeatherRun | None:
        """The newest model run, or None when it cannot be told (never raises)."""


class ElevationProvider(Protocol):
    def elevations(self, points: Sequence[tuple[float, float]], deadline: Deadline) -> list[float]:
        """Ground elevation in metres of each (lat, lon). Raises an upstream error."""


class PassNameProvider(Protocol):
    def names(
        self, points: Sequence[tuple[float, float]], deadline: Deadline
    ) -> dict[tuple[float, float], str]:
        """Names of mountain passes near each (lat, lon); a point without a name is left out."""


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
        body: Any | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, Any]:
        """Return (status, parsed JSON) for an accepted status; otherwise raise an upstream error.

        With `body` the request is a POST of that JSON (and `headers` are added to it): the headers may carry
        a credential, so they are never logged.
        """
        url = self._base_url + path
        where = "/" + path.strip("/").split("/", 1)[0]  # OSRM paths carry coordinates: log the first segment
        attempt = 0
        timed_out = False
        limited = False  # the last answer was "too many requests"
        while True:
            if self._throttle is not None:
                self._throttle.wait()
            connect, read = self._timeouts
            read = deadline.timeout_for(read, self.service)
            wait = 0.0
            limited = False
            try:
                if body is None:
                    response = self._session.get(
                        url,
                        params=params,
                        headers=self._headers,
                        timeout=(min(connect, read), read),
                        allow_redirects=False,
                        stream=True,
                    )
                else:
                    response = self._session.post(
                        url,
                        params=params,
                        json=body,
                        headers={**self._headers, **(headers or {})},
                        timeout=(min(connect, read), read),
                        allow_redirects=False,
                        stream=True,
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
                close = getattr(response, "close", None)
                if close is not None:
                    close()  # a streamed answer we will not read must still give its connection back
                # Service, first path segment and status only: never the query string or the upstream
                # body, which can echo the user's places.
                logger.warning(
                    "upstream %s %s status %d (attempt %d)", self.service, where, status, attempt + 1
                )
                if status == 429:
                    limited = True
                    wait = self._rate_limit_wait(response, attempt)
                elif status < 500:
                    raise UpstreamError(self.service)
            if attempt >= self._policy.retries:
                raise (UpstreamTimeout if timed_out else UpstreamLimited if limited else UpstreamError)(
                    self.service
                )
            if not wait:
                backoffs = self._policy.backoff_s
                wait = backoffs[min(attempt, len(backoffs) - 1)] if backoffs else 0.0
            if not deadline.can_retry(wait):
                raise (UpstreamLimited if limited else UpstreamTimeout)(self.service)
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
        """The JSON body, read in pieces so that one that is too big is refused before it is all in memory."""
        declared = response.headers.get("Content-Length", "")
        if str(declared).isdigit() and int(declared) > MAX_BODY_BYTES:
            self._refuse(response)
        reader = getattr(response, "iter_content", None)
        try:
            if reader is None:
                return response.json()
            chunks: list[bytes] = []
            size = 0
            for chunk in reader(chunk_size=65536):
                size += len(chunk)
                if size > MAX_BODY_BYTES:
                    self._refuse(response)
                chunks.append(chunk)
            return json.loads(b"".join(chunks))
        except (ValueError, requests.RequestException):
            raise UpstreamError(self.service) from None

    def _refuse(self, response: Any) -> None:
        logger.warning("upstream %s answer is too big; refused", self.service)
        close = getattr(response, "close", None)
        if close is not None:
            close()
        raise UpstreamError(self.service)
