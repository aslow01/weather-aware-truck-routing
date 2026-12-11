"""Pieces shared by the plan and heatmap services: geocoding both places, ISO times, cache keys."""

from __future__ import annotations

import time
from datetime import UTC, datetime
from typing import Any

from ..clients.base import Deadline, Geocoder
from ..clients.open_meteo import cell_of
from ..domain.geometry import haversine_mi
from ..domain.models import Place
from ..domain.timezones import estimate_zone, valid_zone
from ..errors import LocationNotFound, SameLocation
from ..validation import TripRequest, resolve_departure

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


def zone_at(lat: float, lon: float, clients, deadline: Deadline) -> tuple[str, str]:
    """(IANA zone, source) of a point: what the forecast provider says about its cell, else an estimate.

    The cell's series is cached, so the plan's own weather request finds it already there. A failing
    provider is not caught: the plan needs the same data next, and would fail the same way.
    """
    cell = cell_of(lat, lon)
    series = clients.weather.series([cell], deadline)[cell]
    zone = valid_zone(getattr(series, "tz", None))
    if zone:
        return zone, "origin"
    return estimate_zone(lat, lon), "estimated"


def origin_zone(origin: Place, clients, deadline: Deadline) -> tuple[str, str]:
    """(IANA zone, source) of the origin: see `zone_at`."""
    return zone_at(origin.lat, origin.lon, clients, deadline)


def resolve_trip_zone(trip: TripRequest, origin: Place, clients, deadline: Deadline) -> TripRequest:
    """The trip with its zone and departure instant, reading the departure on the origin's clock when the
    request did not name a zone."""
    if trip.tz is not None:
        return trip
    tz, source = origin_zone(origin, clients, deadline)
    return resolve_departure(trip, tz, source, clients.clock.now())  # type: ignore[arg-type]


def normalized_trip(trip: TripRequest) -> dict[str, Any]:
    """Cache-key view of a request: case and spacing of place names do not matter."""

    def place(loc) -> Any:
        return list(loc.coords) if loc.coords else " ".join(loc.query.casefold().split())

    key: dict[str, Any] = {
        "origin": place(trip.origin),
        "destination": place(trip.destination),
        # Without a zone the departure is a wall-clock time that the origin's zone will place later.
        "departure_utc": iso_dt(trip.departure_utc) if trip.departure_utc else trip.departure_local,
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
