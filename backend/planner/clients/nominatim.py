"""Nominatim geocoder: coordinates bypass, seeded examples, cache, 1 req/s throttle."""

from __future__ import annotations

import math
from typing import Any, Protocol

from ..domain.models import Place, PlaceCandidate
from ..errors import UpstreamError
from ..validation import LocationInput
from . import cache as wtr_cache
from .base import Clock, Deadline, HttpHelper, RetryPolicy, Throttle

SERVICE = "geocoding"
BASE_URL = "https://nominatim.openstreetmap.org"
_MISSING = "__not_found__"
RESULT_LIMIT = 5
MAX_CANDIDATES = 4
# Another result is a real alternative when it is nearly as important as the best one. Measured on
# "Springfield" (IL .613, MA .611, MO .596, OH .556, OR .494) and "Toronto" (ON .775, then Iowa .46).
CANDIDATE_IMPORTANCE_RATIO = 0.75
_LOCALITY_KEYS = ("city", "town", "village", "hamlet", "municipality", "borough", "suburb")
_SETTLEMENT_TYPES = frozenset(
    {"city", "town", "village", "hamlet", "municipality", "borough", "suburb", "neighbourhood", "state"}
)


class GeocodeTransport(Protocol):
    def search(self, key: str, text: str, countries: str, deadline: Deadline) -> dict[str, Any] | None:
        """Best result as `shape_results` builds it, or None. `key` names the request."""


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
        params = {
            "q": text,
            "format": "jsonv2",
            "limit": str(RESULT_LIMIT),
            "addressdetails": "1",
            "countrycodes": countries,
        }
        _, body = self._http.get_json("/search", params, deadline)
        if not isinstance(body, list):
            raise UpstreamError(SERVICE)
        if body and not isinstance(body[0], dict):
            raise UpstreamError(SERVICE)
        return shape_results([item for item in body if isinstance(item, dict)])


def _country_code(item: dict[str, Any]) -> str | None:
    address = item.get("address")
    code = address.get("country_code") if isinstance(address, dict) else None
    return code.upper() if isinstance(code, str) and len(code) == 2 and code.isalpha() else None


def _state_code(item: dict[str, Any]) -> str | None:
    address = item.get("address")
    if not isinstance(address, dict):
        return None
    iso = address.get("ISO3166-2-lvl4")
    if isinstance(iso, str) and "-" in iso:
        code = iso.split("-", 1)[1]
        if 1 <= len(code) <= 3 and code.isalpha():
            return code.upper()
    return None


def short_label(item: dict[str, Any]) -> str | None:
    """The short label ("Denver, CO") from the address details; None when they are missing."""
    address = item.get("address")
    if not isinstance(address, dict):
        return None
    locality = next((address[k] for k in _LOCALITY_KEYS if isinstance(address.get(k), str)), None)
    state = _state_code(item)
    name = item.get("name") if isinstance(item.get("name"), str) else None
    if locality is None and name is None:
        return None
    parts: list[str] = []
    if item.get("addresstype") not in _SETTLEMENT_TYPES and name:
        parts.append(name)  # a business or a landmark keeps its own name in front of the city
    if locality:
        parts.append(locality)
    elif name and not parts:
        parts.append(name)
    if state:
        parts.append(state)
    return ", ".join(dict.fromkeys(parts)) or None


def _importance(item: dict[str, Any]) -> float:
    value = item.get("importance")
    return float(value) if isinstance(value, int | float) and not isinstance(value, bool) else 0.0


_AREA_TYPES = frozenset({"county", "state_district", "region", "country", "district", "province"})
_AREA_WORDS = (" County", " Parish", " Borough", " Census Area")


def _is_a_region(item: dict[str, Any]) -> bool:
    """A county, state or similar area: it contains a city of the same name, it is not another city."""
    if item.get("addresstype") in _AREA_TYPES:
        return True
    name = item.get("name")
    return (
        item.get("addresstype") not in _SETTLEMENT_TYPES
        and isinstance(name, str)
        and name.endswith(_AREA_WORDS)
    )


def shape_results(items: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The best Nominatim result with a short label, its country and the other places the text could mean.

    Another result is offered when its importance is at least 75% of the best one's and its label differs.
    Raw results never reach the cache or the fixtures: only these few fields do.
    """
    if not items:
        return None
    best = items[0]
    long_name = best.get("display_name")
    label = short_label(best) or (long_name if isinstance(long_name, str) else None)
    shaped: dict[str, Any] = {
        "lat": best.get("lat"),
        "lon": best.get("lon"),
        "display_name": long_name,
        "label": label,
        "country": _country_code(best),
        "candidates": [],
    }
    top = _importance(best)
    seen = {label}
    for other in items[1:]:
        other_label = short_label(other)
        if other_label is None or other_label in seen or top <= 0 or _is_a_region(other):
            continue
        if _importance(other) < CANDIDATE_IMPORTANCE_RATIO * top:
            continue
        seen.add(other_label)
        shaped["candidates"].append(
            {"query": other_label, "label": other_label, "lat": other.get("lat"), "lon": other.get("lon")}
        )
        if len(shaped["candidates"]) >= MAX_CANDIDATES:
            break
    return shaped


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
    long_name = label.strip()[:300]
    short = result.get("label")
    short = short.strip()[:120] if isinstance(short, str) and short.strip() else long_name
    country = result.get("country")
    if not (isinstance(country, str) and len(country) == 2 and country.isalpha()):
        country = None
    return Place(
        query=query,
        label=short,
        lat=lat,
        lon=lon,
        full_label=long_name if long_name != short else None,
        country=country.upper() if country else None,
        candidates=_candidates(result.get("candidates")),
    )


def _candidates(raw: Any) -> tuple[PlaceCandidate, ...]:
    """Candidates from a stored result; a malformed one is dropped (it is an extra, never an error)."""
    if not isinstance(raw, list):
        return ()
    found = []
    for item in raw[:MAX_CANDIDATES]:
        try:
            lat, lon = float(item["lat"]), float(item["lon"])
            label, query = item["label"], item["query"]
        except (KeyError, TypeError, ValueError):
            continue
        ok = math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180
        if ok and isinstance(label, str) and isinstance(query, str) and label.strip() and query.strip():
            found.append(PlaceCandidate(query.strip()[:120], label.strip()[:120], lat, lon))
    return tuple(found)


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
