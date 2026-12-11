"""Heatmap service: corridor lattice, weather per node, 49 hourly frames."""

from __future__ import annotations

import time
from typing import Any

from ..clients import cache as wtr_cache
from ..clients.base import Deadline
from ..clients.factory import Clients
from ..clients.open_meteo import cell_of
from ..domain.heatmap import FRAMES, HeatmapFrames, build_lattice, heatmap_start, pack_frames
from ..validation import TripRequest
from .alternatives import cached_routes
from .common import iso_dt, iso_ts, normalized_trip, resolve_places, resolve_trip_zone, with_cached_timings

STEP_S = 3600


def build_heatmap(trip: TripRequest, clients: Clients, deadline: Deadline) -> dict[str, Any]:
    started = time.perf_counter()
    key = wtr_cache.heatmap_key(clients.mode, normalized_trip(trip))
    cached = wtr_cache.cache_get(key)
    if isinstance(cached, dict):
        return with_cached_timings(cached, started)

    origin, destination = resolve_places(trip, clients.geocoder, deadline)
    trip = resolve_trip_zone(trip, origin, clients, deadline)
    route_set = cached_routes(trip, origin, destination, clients, deadline)
    lattice = build_lattice(route_set.routes)
    t_routing = time.perf_counter()

    cells = [cell_of(lat, lon) for lat, lon in zip(lattice.lats, lattice.lons, strict=True)]
    series = clients.weather.series(set(cells), deadline)
    t_weather = time.perf_counter()

    frames: HeatmapFrames = pack_frames(
        [series.get(cell) for cell in cells],
        heatmap_start(int(trip.departure_utc.timestamp())),
        trip.weight_lb,
    )
    done = time.perf_counter()
    body = {
        "start_utc": iso_ts(heatmap_start(int(trip.departure_utc.timestamp()))),
        "hours": FRAMES,
        "step_s": STEP_S,
        "tz": trip.tz,
        "weight_lb": trip.weight_lb,
        "cell": lattice.cell_json(),
        "count": lattice.count,
        "lat": list(lattice.lats),
        "lon": list(lattice.lons),
        "risk": frames.risk,
        "wind_mph": frames.wind_mph,
        "rain_in_hr_x1000": frames.rain_in_hr_x1000,
        "snow_in_hr_x1000": frames.snow_in_hr_x1000,
        "meta": {
            "mode": clients.mode,
            "weather_source": clients.weather.source,
            "generated_at": iso_dt(clients.clock.now()),
            "timings_ms": {
                "routing": round((t_routing - started) * 1000),
                "weather": round((t_weather - t_routing) * 1000),
                "total": round((done - started) * 1000),
            },
        },
    }
    wtr_cache.cache_set(key, body, wtr_cache.TTL_HEATMAP_S)
    return body
