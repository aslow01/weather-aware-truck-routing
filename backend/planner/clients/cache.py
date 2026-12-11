"""Key builders, TTLs and safe get/set on the single LocMemCache. A cache error is a miss."""

from __future__ import annotations

import hashlib
import json
import logging
from typing import Any

from django.core.cache import caches

logger = logging.getLogger(__name__)

PREFIX = "wtr1"

TTL_GEOCODE_S = 30 * 24 * 3600
TTL_GEOCODE_MISSING_S = 3600
TTL_OSRM_S = 24 * 3600
TTL_WEATHER_S = 30 * 60
TTL_ROUTES_S = 3600
TTL_ROUTES_FALLBACK_S = 120  # routes a stand-in router drew while the preferred one was down
TTL_PLAN_PREWARM_S = 900  # plans of the example trips, refreshed by the keep-warm call every 10 minutes
TTL_PLAN_S = 300
TTL_HEATMAP_S = 300
TTL_STOPS_S = 6 * 3600
TTL_ELEVATION_S = 30 * 24 * 3600
TTL_RUN_S = 5 * 60
TTL_PASSES_S = 24 * 3600
TTL_NWS_ALERTS_S = 5 * 60
TTL_NWS_ZONE_S = 24 * 3600  # zone borders change a few times a year
TTL_NWS_STATIONS_S = 24 * 3600  # which stations are near a place does not change
TTL_NWS_OBSERVATION_S = 10 * 60  # stations report hourly (some every 5 minutes)
TTL_NWS_FAILURE_S = 60  # after a failure, do not ask again for a minute: the plan must not wait for it

_MISS = object()


def _digest(*parts: str) -> str:
    return hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()


def geocode_key(mode: str, normalized: str) -> str:
    return f"{PREFIX}:{mode}:geo:{_digest(normalized)}"


def osrm_key(mode: str, path: str, params: dict[str, str]) -> str:
    return f"{PREFIX}:{mode}:osrm:{request_digest(path, params)}"


def request_digest(path: str, params: dict[str, str]) -> str:
    """sha256 of the URL path plus the sorted query: also the stem of fixture file names."""
    query = "&".join(f"{k}={params[k]}" for k in sorted(params))
    return _digest(f"{path}?{query}")


def weather_key(mode: str, cell: tuple[int, int]) -> str:
    return f"{PREFIX}:{mode}:wx:{cell[0]}:{cell[1]}"


def spot_key(mode: str, spot: tuple[int, int, int]) -> str:
    return f"{PREFIX}:{mode}:wxs:{spot[0]}:{spot[1]}:{spot[2]}"


def run_key(mode: str) -> str:
    return f"{PREFIX}:{mode}:wxrun"


def elevation_key(mode: str, digest: str) -> str:
    return f"{PREFIX}:{mode}:elev:{digest}"


def passes_key(mode: str, search: str) -> str:
    return f"{PREFIX}:{mode}:passes:{_digest(search)}"


def routes_key(mode: str, points: list[tuple[float, float]], engine: str = "osrm") -> str:
    # The OSRM key stays what it was; another engine draws other roads and keeps its own entries.
    suffix = "" if engine == "osrm" else f"|{engine}"
    return f"{PREFIX}:{mode}:routes:{_digest(json.dumps(points) + suffix)}"


def plan_key(mode: str, normalized: dict[str, Any]) -> str:
    return f"{PREFIX}:{mode}:plan:{_digest(json.dumps(normalized, sort_keys=True))}"


def heatmap_key(mode: str, normalized: dict[str, Any]) -> str:
    return f"{PREFIX}:{mode}:heat:{_digest(json.dumps(normalized, sort_keys=True))}"


def stops_key(mode: str, search: str) -> str:
    return f"{PREFIX}:{mode}:stops:{_digest(search)}"


def nws_alerts_key(mode: str, areas: tuple[str, ...]) -> str:
    return f"{PREFIX}:{mode}:nws:alerts:{_digest(','.join(areas))}"


def nws_zone_key(mode: str, zone_id: str) -> str:
    return f"{PREFIX}:{mode}:nws:zone:{zone_id}"


def nws_stations_key(mode: str, lat: float, lon: float) -> str:
    return f"{PREFIX}:{mode}:nws:stations:{lat:.2f}:{lon:.2f}"


def nws_observation_key(mode: str, station: str) -> str:
    return f"{PREFIX}:{mode}:nws:obs:{station}"


def nws_failure_key(mode: str, what: str) -> str:
    return f"{PREFIX}:{mode}:nws:failed:{_digest(what)}"


def cache_get(key: str) -> Any | None:
    try:
        value = caches["default"].get(key, _MISS)
    except Exception:
        logger.warning("cache get failed")
        return None
    return None if value is _MISS else value


def cache_set(key: str, value: Any, ttl: int) -> None:
    try:
        caches["default"].set(key, value, ttl)
    except Exception:
        logger.warning("cache set failed")
