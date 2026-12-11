"""Plan service: geocode, routes, checkpoints and ETAs, weather, risk, recommendation."""

from __future__ import annotations

import time
from decimal import Decimal
from typing import Any
from urllib.parse import quote, urlencode

from django.conf import settings

from ..clients import cache as wtr_cache
from ..clients.base import Deadline
from ..clients.factory import Clients
from ..clients.open_meteo import cell_of
from ..domain.geometry import encode_polyline
from ..domain.models import Checkpoint, RouteGeometry, SamplePoint
from ..domain.recommend import (
    Recommendation,
    metrics_from_summary,
    recommend,
    score_breakdown,
    summarize_route,
)
from ..domain.sampling import arrival_ts, route_stops, sample_route
from ..domain.units import rhu
from ..domain.weather_time import evaluate_checkpoint
from ..errors import BeyondForecast, TooManyCheckpoints, UpstreamError
from ..validation import INTERVALS_MI, TripRequest
from .alternatives import IDS, RouteSet, cached_routes
from .common import iso_dt, iso_ts, normalized_trip, resolve_places, with_cached_timings

MAX_PLAN_CELLS = 400
GAP_MESSAGE = "Some checkpoints use the nearest forecast hour because a value was missing."


def _mi(value: float) -> float:
    return float(rhu(value, "0.1"))


def _num(value: Decimal) -> float:
    return float(value)


def _cells(points_by_route: list[list[SamplePoint]]) -> set[tuple[int, int]]:
    return {cell_of(p.lat, p.lon) for points in points_by_route for p in points}


def _check_budget(trip: TripRequest, routes: RouteSet, points_by_route: list[list[SamplePoint]]) -> None:
    if len(_cells(points_by_route)) <= MAX_PLAN_CELLS:
        return
    allowed = []
    for interval in INTERVALS_MI:
        if interval <= trip.interval_mi:
            continue
        others = [sample_route(r, interval, 0) for r in routes.routes]
        if len(_cells(others)) <= MAX_PLAN_CELLS:
            allowed.append(interval)
    raise TooManyCheckpoints(trip.interval_mi, allowed)


def _checkpoint_json(cp: Checkpoint) -> dict[str, Any]:
    p, w = cp.point, cp.weather
    return {
        "index": p.index,
        "lat": p.lat,
        "lon": p.lon,
        "mile": _mi(p.mile),
        "represented_mi": _mi(p.represented_mi),
        "eta_utc": iso_ts(p.eta_ts),
        "weather": {
            "forecast_time_utc": iso_ts(w.forecast_ts),
            "wind_mph": w.wind_mph,
            "gust_mph": w.gust_mph,
            "rain_in_hr": _num(w.rain_in_hr),
            "snow_in_hr": _num(w.snow_in_hr),
            "filled": w.filled,
        },
        "levels": cp.levels,
        "load_rule": cp.load_rule,
        "level": cp.level,
        "score": cp.score,
        "reasons": cp.reasons,
        "reasons_data": cp.reasons_data,
        "decider": cp.decider,
    }


def _route_json(
    route_id: str,
    route: RouteGeometry,
    checkpoints: list[Checkpoint],
    summary,
    recommendation: Recommendation,
    departure_ts: int,
) -> dict[str, Any]:
    return {
        "id": route_id,
        "name": route.display_name(route_id),
        "source": route.source,
        "distance_mi": _mi(route.distance_mi),
        "driving_s": route.driving_s,
        "duration_s": route.duration_s,
        "osrm_duration_s": route.osrm_duration_s,
        "departure_utc": iso_ts(departure_ts),
        "arrival_utc": iso_ts(arrival_ts(route, departure_ts)),
        "stops": [
            {
                "kind": s.kind,
                "mile": s.mile,
                "start_utc": iso_ts(s.start_ts),
                "duration_s": s.duration_s,
                "lat": s.lat,
                "lon": s.lon,
            }
            for s in route_stops(route, departure_ts)
        ],
        "geometry": encode_polyline(route.coords),
        "rank": recommendation.rank_of(route_id),
        "recommended": route_id == recommendation.route_id,
        "summary": {
            "miles_by_level": summary.miles_by_level,
            "avg_risk": summary.avg_risk,
            "max_level": summary.max_level,
            "checkpoint_count": summary.checkpoint_count,
        },
        "score_breakdown": score_breakdown(summary, route.distance_mi),
        "checkpoints": [_checkpoint_json(cp) for cp in checkpoints],
    }


def heatmap_query(trip: TripRequest) -> str:
    pairs = [
        ("origin", trip.origin.query),
        ("destination", trip.destination.query),
        ("departure", trip.departure_local),
        ("tz", trip.tz),
        ("weight_lb", str(trip.weight_lb)),
    ]
    if trip.scenario == "demo":
        pairs.append(("scenario", "demo"))
    return urlencode(pairs, quote_via=quote)


def sources(clients: Clients) -> dict[str, str]:
    synthetic = clients.weather.source == "synthetic"
    return {
        "routing": (
            f"OSRM (car profile, truck speed cap {settings.WTR_TRUCK_MAX_SPEED_MPH:g} mph, "
            "US Hours-of-Service breaks)"
        ),
        "geocoding": "Nominatim",
        "weather": "Synthetic demo storms" if synthetic else "Open-Meteo",
    }


def _warnings(route_count: int, recommendation: Recommendation, gap_filled: bool) -> list[dict[str, str]]:
    warnings = []
    if route_count == 1:
        warnings.append(
            {
                "code": "fewer_than_three_routes",
                "message": "Only 1 route was found for this trip.",
                "params": {"count": 1},
            }
        )
    elif route_count == 2:
        warnings.append(
            {
                "code": "fewer_than_three_routes",
                "message": "Only 2 distinct routes were found for this trip; both are shown.",
                "params": {"count": 2},
            }
        )
    by_code = {w.code: w for w in recommendation.warnings}
    for code in ("no_safe_route", "severe_on_recommended"):
        if code in by_code:
            warnings.append({"code": code, "message": by_code[code].message, "params": by_code[code].params})
    if gap_filled:
        warnings.append({"code": "weather_gap_filled", "message": GAP_MESSAGE, "params": {}})
    return warnings


def build_plan(trip: TripRequest, clients: Clients, deadline: Deadline) -> dict[str, Any]:
    started = time.perf_counter()
    key = wtr_cache.plan_key(clients.mode, normalized_trip(trip))
    cached = wtr_cache.cache_get(key)
    if isinstance(cached, dict):
        return with_cached_timings(cached, started)

    t0 = time.perf_counter()
    origin, destination = resolve_places(trip, clients.geocoder, deadline)
    t_geocode = time.perf_counter()
    route_set = cached_routes(trip, origin, destination, clients, deadline)
    t_routing = time.perf_counter()

    departure_ts = int(trip.departure_utc.timestamp())
    points_by_route = [sample_route(r, trip.interval_mi, departure_ts) for r in route_set.routes]
    _check_budget(trip, route_set, points_by_route)

    series = clients.weather.series(_cells(points_by_route), deadline)
    t_weather = time.perf_counter()

    evaluated = _evaluate_all(points_by_route, series, trip.weight_lb)
    routes_json = []
    metrics = []
    summaries = []
    ids = IDS[: len(route_set.routes)]
    for route_id, route, checkpoints in zip(ids, route_set.routes, evaluated, strict=True):
        summary = summarize_route(checkpoints, route.distance_mi)
        summaries.append(summary)
        metrics.append(metrics_from_summary(route_id, summary, route.duration_s, route.distance_mi))
    recommendation = recommend(metrics)
    for route_id, route, checkpoints, summary in zip(
        ids, route_set.routes, evaluated, summaries, strict=True
    ):
        routes_json.append(_route_json(route_id, route, checkpoints, summary, recommendation, departure_ts))

    gap_filled = any(cp.weather.filled for checkpoints in evaluated for cp in checkpoints)
    done = time.perf_counter()
    body = {
        "request": {
            "origin": origin.to_json(),
            "destination": destination.to_json(),
            "departure_local": trip.departure_local,
            "tz": trip.tz,
            "departure_utc": iso_dt(trip.departure_utc),
            "weight_lb": trip.weight_lb,
            "interval_mi": trip.interval_mi,
            "scenario": trip.scenario,
        },
        "routes": routes_json,
        "recommendation": {
            "route_id": recommendation.route_id,
            "reason_code": recommendation.reason_code,
            "reason": recommendation.reason,
            "reason_data": recommendation.reason_data,
            "avoids_no_travel": recommendation.avoids_no_travel,
            "ranking": list(recommendation.ranking),
        },
        "warnings": _warnings(len(route_set.routes), recommendation, gap_filled),
        "heatmap_query": heatmap_query(trip),
        "meta": {
            "mode": clients.mode,
            "weather_source": clients.weather.source,
            "generated_at": iso_dt(clients.clock.now()),
            "sources": sources(clients),
            "timings_ms": {
                "geocode": round((t_geocode - t0) * 1000),
                "routing": round((t_routing - t_geocode) * 1000),
                "weather": round((t_weather - t_routing) * 1000),
                "total": round((done - started) * 1000),
            },
        },
    }
    wtr_cache.cache_set(key, body, wtr_cache.TTL_PLAN_S)
    return body


def _evaluate_all(points_by_route, series, weight_lb: int) -> list[list[Checkpoint]]:
    """Classify every checkpoint. `beyond_forecast` wins over a missing-value gap, whatever the order."""
    pending: UpstreamError | None = None
    result: list[list[Checkpoint]] = []
    for points in points_by_route:
        checkpoints: list[Checkpoint] = []
        for point in points:
            try:
                checkpoints.append(
                    evaluate_checkpoint(point, series[cell_of(point.lat, point.lon)], weight_lb)
                )
            except BeyondForecast:
                raise
            except UpstreamError as error:
                pending = pending or error
        result.append(checkpoints)
    if pending is not None:
        raise pending
    return result
