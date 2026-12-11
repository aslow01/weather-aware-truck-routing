"""Stops service: truck-relevant places near a point, nearest first, from OpenStreetMap."""

from __future__ import annotations

import time
from typing import Any

from ..clients.base import Deadline
from ..clients.factory import Clients
from ..domain.stops import find_nearby
from ..errors import ApiError
from ..validation import StopsRequest
from .common import iso_dt

ATTRIBUTION = "Places from OpenStreetMap contributors (ODbL), via the Overpass API."


def build_stops(request: StopsRequest, clients: Clients, deadline: Deadline) -> dict[str, Any]:
    if clients.stops is None:
        raise ApiError()  # a programming error: every real client set has a stops provider
    started = time.perf_counter()
    candidates = clients.stops.around(request.lat, request.lon, request.radius_mi, deadline)
    nearby = find_nearby(candidates, request.lat, request.lon, request.radius_mi, 10_000, request.need)
    return {
        "request": {
            "lat": request.lat,
            "lon": request.lon,
            "radius_mi": request.radius_mi,
            "limit": request.limit,
            "need": request.need,
        },
        "stops": nearby[: request.limit],
        "total": len(nearby),
        "meta": {
            "mode": clients.mode,
            "source": clients.stops.source,
            "attribution": ATTRIBUTION,
            "generated_at": iso_dt(clients.clock.now()),
            "timings_ms": {"total": round((time.perf_counter() - started) * 1000)},
        },
    }
