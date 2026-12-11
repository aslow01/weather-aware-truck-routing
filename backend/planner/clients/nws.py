"""National Weather Service (api.weather.gov) adapter: active alerts of some states and the border of a zone.

The browser never talks to the NWS (the page's security policy only allows its own origin); the server does,
for the states a route crosses. Polite and never in the way: a named User-Agent without any e-mail address,
short timeouts, no retry storm, caches (alerts 5 minutes, zone borders a day), a small time budget of its own
and a one-minute memory of a failure. If the NWS is slow or down the plan is built without alerts and says so.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Protocol

from ..domain.nws import Alert, Shape, parse_alerts, parse_shape
from ..domain.observations import Observation, parse_observation, station_ids
from ..errors import ApiError
from . import cache as wtr_cache
from .base import Clock, Deadline, HttpHelper, RetryPolicy

logger = logging.getLogger(__name__)

SERVICE = "alerts"
BASE_URL = "https://api.weather.gov"
OBSERVATION_BUDGET_S = 3.5  # the thermometer readings of both ends, asked for while the forecast is
BUDGET_S = 5.0  # the alerts step never takes longer than this; it runs while the forecast is being fetched
MIN_PARENT_REMAINING_S = 6.0  # with less time than this left for the whole request, alerts are skipped
# Uncached zone borders fetched for one request (the rest make the answer "partial"). The 8 second budget
# is what really limits it; this only bounds a request that names hundreds of zones. Measured on a winter day
# along Dallas to Atlanta: 48 zones, about 2 seconds with 6 at a time; a border is then cached for a day.
MAX_ZONE_FETCHES = 80
PARALLEL = 6
_NO_BORDER = "__no_border__"
_NO_REPORT = "__no_report__"
MAX_REPORT_AGE_S = 2 * 3600


class NwsUnavailable(Exception):
    """The NWS could not be asked or did not answer in time. The plan carries on without alerts."""


class NwsTransport(Protocol):
    def alerts(self, areas: Sequence[str], deadline: Deadline) -> dict[str, Any]:
        """Raw `/alerts/active` body for the states."""

    def zone(self, zone_id: str, deadline: Deadline) -> dict[str, Any] | None:
        """Raw forecast-zone body (with `geometry`), or None when the NWS does not know the zone."""

    def stations(self, lat: float, lon: float, deadline: Deadline) -> dict[str, Any] | None:
        """Raw list of the stations near a place (nearest first), or None outside the NWS's area."""

    def observation(self, station: str, deadline: Deadline) -> dict[str, Any] | None:
        """Raw latest report of a station, or None when it has none."""


class HttpNwsTransport:
    def __init__(
        self, user_agent: str, clock: Clock, base_url: str = BASE_URL, session: Any | None = None
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._http = HttpHelper(
            service=SERVICE,
            base_url=base_url,
            user_agent=user_agent,
            timeouts=(1.5, 2.5),
            policy=RetryPolicy(retries=0),
            clock=clock,
            session=session,
        )

    def alerts(self, areas: Sequence[str], deadline: Deadline) -> dict[str, Any]:
        params = {"area": ",".join(areas), "status": "actual"}
        _, body = self._http.get_json("/alerts/active", params, deadline)
        return body

    def zone(self, zone_id: str, deadline: Deadline) -> dict[str, Any] | None:
        # Flood and storm warnings name counties (`ALC001`), the rest forecast zones (`WYZ106`).
        kind = "county" if zone_id[2] == "C" else "forecast"
        status, body = self._http.get_json(f"/zones/{kind}/{zone_id}", None, deadline, accept=(200, 404))
        return body if status == 200 else None

    def stations(self, lat: float, lon: float, deadline: Deadline) -> dict[str, Any] | None:
        status, point = self._http.get_json(f"/points/{lat:.4f},{lon:.4f}", None, deadline, accept=(200, 404))
        props = point.get("properties") if status == 200 and isinstance(point, dict) else None
        path = _stations_path(self._base_url, props.get("observationStations") if props else None)
        if path is None:
            return None
        _, body = self._http.get_json(path, {"limit": "4"}, deadline)
        return body

    def observation(self, station: str, deadline: Deadline) -> dict[str, Any] | None:
        if not _STATION_ID.match(station):
            return None
        status, body = self._http.get_json(
            f"/stations/{station}/observations/latest", None, deadline, accept=(200, 404)
        )
        return body if status == 200 else None


_STATION_LIST_PATH = re.compile(r"^/gridpoints/[A-Z0-9]{2,4}/[0-9]{1,4},[0-9]{1,4}/stations$")
_STATION_ID = re.compile(r"^[A-Z0-9]{3,6}$")


def _stations_path(base_url: str, url: Any) -> str | None:
    """The path of the station list a `/points` answer points to, only if it is on the NWS host itself."""
    if not isinstance(url, str) or not url.startswith(base_url):
        return None
    path = url[len(base_url) :]
    return path if _STATION_LIST_PATH.match(path) else None


def keep_border_only(body: Any) -> dict[str, Any]:
    """A zone body reduced to its id and geometry: the rest is metadata nobody reads."""
    if not isinstance(body, dict):
        return {}
    props = body.get("properties")
    ident = props.get("id") if isinstance(props, dict) else None
    return {"id": ident, "geometry": body.get("geometry")}


class NwsProvider:
    """Cached, budgeted access to the NWS. `source` names it in `meta.sources`."""

    source = "National Weather Service"

    def __init__(self, transport: NwsTransport, mode: str, clock: Clock) -> None:
        self._transport = transport
        self._mode = mode
        self._clock = clock

    def budget(self, parent: Deadline, seconds: float = BUDGET_S) -> Deadline:
        """The deadline for an NWS step: its own budget, never more than the request has left."""
        left = parent.remaining() - MIN_PARENT_REMAINING_S
        if left <= 0:
            raise NwsUnavailable()
        return Deadline(self._clock, min(seconds, left))

    def active_alerts(self, areas: tuple[str, ...], deadline: Deadline) -> tuple[list[Alert], int]:
        """(alerts that matter to a truck in these states, unix time they were fetched)."""
        key = wtr_cache.nws_alerts_key(self._mode, areas)
        cached = wtr_cache.cache_get(key)
        if isinstance(cached, tuple) and len(cached) == 2:
            return cached
        failed = wtr_cache.nws_failure_key(self._mode, ",".join(areas))
        if wtr_cache.cache_get(failed):
            raise NwsUnavailable()
        try:
            body = self._transport.alerts(areas, deadline)
        except (ApiError, ValueError, OSError) as error:
            logger.warning("nws alerts failed: %s", type(error).__name__)
            wtr_cache.cache_set(failed, True, wtr_cache.TTL_NWS_FAILURE_S)
            raise NwsUnavailable() from None
        result = (parse_alerts(body), int(self._clock.now().timestamp()))
        wtr_cache.cache_set(key, result, wtr_cache.TTL_NWS_ALERTS_S)
        return result

    def zones(self, zone_ids: Sequence[str], deadline: Deadline) -> tuple[dict[str, Shape], list[str]]:
        """(borders by zone id, ids that could not be had). Cached borders cost nothing."""
        shapes: dict[str, Shape] = {}
        missing: list[str] = []
        to_fetch: list[str] = []
        for zone_id in zone_ids:
            cached = wtr_cache.cache_get(wtr_cache.nws_zone_key(self._mode, zone_id))
            if isinstance(cached, Shape):
                shapes[zone_id] = cached
            elif cached == _NO_BORDER:
                missing.append(zone_id)
            else:
                to_fetch.append(zone_id)
        missing.extend(to_fetch[MAX_ZONE_FETCHES:])
        to_fetch = to_fetch[:MAX_ZONE_FETCHES]
        if to_fetch:
            with ThreadPoolExecutor(max_workers=min(PARALLEL, len(to_fetch))) as pool:
                outcomes = list(pool.map(lambda z: self._fetch_zone(z, deadline), to_fetch))
            for zone_id, outcome in zip(to_fetch, outcomes, strict=True):
                if isinstance(outcome, Shape):
                    shapes[zone_id] = outcome
                else:
                    missing.append(zone_id)
        return shapes, missing

    def observation(self, lat: float, lon: float, deadline: Deadline) -> Observation | None:
        """The latest fresh report of the nearest station that has one (of the first three), or None."""
        stations = self._stations_near(lat, lon, deadline)
        now_ts = int(self._clock.now().timestamp())
        for station in stations[:3]:
            key = wtr_cache.nws_observation_key(self._mode, station)
            cached = wtr_cache.cache_get(key)
            if cached is None:
                try:
                    body = self._transport.observation(station, deadline)
                except (ApiError, ValueError, OSError) as error:
                    logger.warning("nws observation failed: %s", type(error).__name__)
                    continue
                cached = parse_observation(body, now_ts) or _NO_REPORT
                wtr_cache.cache_set(key, cached, wtr_cache.TTL_NWS_OBSERVATION_S)
            if isinstance(cached, Observation) and now_ts - cached.observed_ts <= MAX_REPORT_AGE_S:
                return cached
        return None

    def _stations_near(self, lat: float, lon: float, deadline: Deadline) -> list[str]:
        key = wtr_cache.nws_stations_key(self._mode, lat, lon)
        cached = wtr_cache.cache_get(key)
        if isinstance(cached, list):
            return cached
        failed = wtr_cache.nws_failure_key(self._mode, f"stations:{lat:.2f},{lon:.2f}")
        if wtr_cache.cache_get(failed):
            return []
        try:
            found = station_ids(self._transport.stations(lat, lon, deadline))
        except (ApiError, ValueError, OSError) as error:
            logger.warning("nws stations failed: %s", type(error).__name__)
            wtr_cache.cache_set(failed, True, wtr_cache.TTL_NWS_FAILURE_S)
            return []
        wtr_cache.cache_set(key, found, wtr_cache.TTL_NWS_STATIONS_S)
        return found

    def _fetch_zone(self, zone_id: str, deadline: Deadline) -> Shape | None:
        try:
            body = self._transport.zone(zone_id, deadline)
        except (ApiError, ValueError, OSError) as error:
            logger.warning("nws zone failed: %s", type(error).__name__)
            return None
        shape = parse_shape(body.get("geometry")) if isinstance(body, dict) else None
        # A zone the NWS does not know or has no border for is remembered for a day, so it is asked once.
        wtr_cache.cache_set(
            wtr_cache.nws_zone_key(self._mode, zone_id),
            shape if shape is not None else _NO_BORDER,
            wtr_cache.TTL_NWS_ZONE_S,
        )
        return shape
