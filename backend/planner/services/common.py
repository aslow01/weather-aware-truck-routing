"""Pieces shared by the plan and heatmap services: geocoding both places, ISO times, cache keys."""

from __future__ import annotations

import time
from datetime import UTC, datetime
from typing import Any

from ..clients.base import Deadline, Geocoder
from ..domain.geometry import haversine_mi
from ..domain.models import Place
from ..errors import LocationNotFound, SameLocation
from ..validation import TripRequest

SAME_LOCATION_MI = 1.0


def iso_ts(ts: int | float) -> str:
    """Unix seconds -> `2026-12-10T15:00:00Z`."""
    return datetime.fromtimestamp(ts, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def iso_dt(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def resolve_places(trip: TripRequest, geocoder: Geocoder, deadline: Deadline) -> tuple[Place, Place]:
    """Geocode origin then destination (both, even when the first is missing), then check they differ."""
    origin = geocoder.geocode(trip.origin, deadline)
    destination = geocoder.geocode(trip.destination, deadline)
    missing = {}
    if origin is None:
        missing["origin"] = trip.origin.query
    if destination is None:
        missing["destination"] = trip.destination.query
    if missing:
        raise LocationNotFound(missing)
    assert origin is not None and destination is not None
    if haversine_mi(origin.lat, origin.lon, destination.lat, destination.lon) < SAME_LOCATION_MI:
        raise SameLocation()
    return origin, destination


def normalized_trip(trip: TripRequest) -> dict[str, Any]:
    """Cache-key view of a request: case and spacing of place names do not matter."""

    def place(loc) -> Any:
        return list(loc.coords) if loc.coords else " ".join(loc.query.casefold().split())

    key: dict[str, Any] = {
        "origin": place(trip.origin),
        "destination": place(trip.destination),
        "departure_utc": iso_dt(trip.departure_utc),
        "tz": trip.tz,
        "weight_lb": trip.weight_lb,
        "scenario": trip.scenario,
    }
    if trip.endpoint == "plan":
        key["interval_mi"] = trip.interval_mi
    return key


def with_cached_timings(body: dict[str, Any], started: float) -> dict[str, Any]:
    """A cache hit reports what this request took, not the timings of the request that filled the cache."""
    total = round((time.perf_counter() - started) * 1000)
    return {**body, "meta": {**body["meta"], "timings_ms": {"total": total}}}
