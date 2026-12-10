"""Nominatim geocoder: coordinates bypass, seeded examples, cache, 1 req/s throttle."""

from __future__ import annotations

import math
from typing import Any, Protocol

from ..domain.models import Place
from ..errors import UpstreamError
from ..validation import LocationInput
from . import cache as wtr_cache
from .base import Clock, Deadline, HttpHelper, RetryPolicy, Throttle

SERVICE = "geocoding"
BASE_URL = "https://nominatim.openstreetmap.org"
_MISSING = "__not_found__"


class GeocodeTransport(Protocol):
    def search(self, key: str, text: str, countries: str, deadline: Deadline) -> dict[str, Any] | None:
        """First Nominatim result (`lat`, `lon`, `display_name`) or None. `key` names the request."""


def normalize_key(text: str, countries: str) -> str:
    return " ".join(text.casefold().split()) + "|" + countries


class HttpGeocodeTransport:
    def __init__(self, user_agent: str, clock: Clock, session: Any | None = None) -> None:
        self._http = HttpHelper(
            service=SERVICE,
            base_url=BASE_URL,
            user_agent=user_agent,
            timeouts=(3.0, 8.0),
            policy=RetryPolicy(retries=1, backoff_s=(0.5,)),
            clock=clock,
            throttle=Throttle(1.0, clock),
            session=session,
        )

    def search(self, key: str, text: str, countries: str, deadline: Deadline) -> dict[str, Any] | None:
        params = {"q": text, "format": "jsonv2", "limit": "1", "countrycodes": countries}
        _, body = self._http.get_json("/search", params, deadline)
        if not isinstance(body, list):
            raise UpstreamError(SERVICE)
        if not body:
            return None
        first = body[0]
        if not isinstance(first, dict):
            raise UpstreamError(SERVICE)
        return {k: first.get(k) for k in ("lat", "lon", "display_name")}


def place_from_result(query: str, result: dict[str, Any]) -> Place:
    """Build a Place from a (possibly hostile) Nominatim result; any malformed field is an upstream error."""
    try:
        lat, lon = float(result["lat"]), float(result["lon"])
        label = result["display_name"]
    except (KeyError, TypeError, ValueError):
        raise UpstreamError(SERVICE) from None
    if not (math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
        raise UpstreamError(SERVICE)
    if not isinstance(label, str) or not label.strip():
        raise UpstreamError(SERVICE)
    return Place(query=query, label=label.strip()[:300], lat=lat, lon=lon)


class CachedGeocoder:
    def __init__(
        self,
        transport: GeocodeTransport,
        mode: str,
        countries: str,
        seeds: dict[str, dict[str, Any]] | None = None,
    ) -> None:
        self._transport = transport
        self._mode = mode
        self._countries = countries
        self._seeds = seeds or {}

    def geocode(self, location: LocationInput, deadline: Deadline) -> Place | None:
        if location.coords is not None:
            lat, lon = location.coords
            return Place(query=location.query, label=location.label, lat=lat, lon=lon)
        key = normalize_key(location.query, self._countries)
        seed = self._seeds.get(key)
        if seed is not None:
            return place_from_result(location.query, seed)
        cache_key = wtr_cache.geocode_key(self._mode, key)
        cached = wtr_cache.cache_get(cache_key)
        if cached == _MISSING:
            return None
        if isinstance(cached, dict):
            return place_from_result(location.query, cached)
        result = self._transport.search(key, location.query, self._countries, deadline)
        if result is None:
            wtr_cache.cache_set(cache_key, _MISSING, wtr_cache.TTL_GEOCODE_MISSING_S)
            return None
        place = place_from_result(location.query, result)  # validates before it is cached
        wtr_cache.cache_set(cache_key, result, wtr_cache.TTL_GEOCODE_S)
        return place
