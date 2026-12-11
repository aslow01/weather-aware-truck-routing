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
TTL_PLAN_S = 300
TTL_HEATMAP_S = 300
TTL_STOPS_S = 6 * 3600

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


def routes_key(mode: str, points: list[tuple[float, float]]) -> str:
    return f"{PREFIX}:{mode}:routes:{_digest(json.dumps(points))}"


def plan_key(mode: str, normalized: dict[str, Any]) -> str:
    return f"{PREFIX}:{mode}:plan:{_digest(json.dumps(normalized, sort_keys=True))}"


def heatmap_key(mode: str, normalized: dict[str, Any]) -> str:
    return f"{PREFIX}:{mode}:heat:{_digest(json.dumps(normalized, sort_keys=True))}"


def stops_key(mode: str, search: str) -> str:
    return f"{PREFIX}:{mode}:stops:{_digest(search)}"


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
