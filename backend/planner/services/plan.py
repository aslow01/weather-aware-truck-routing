"""Plan service: geocode, routes, checkpoints and ETAs, weather, risk, recommendation."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Sequence
from concurrent.futures import Future, ThreadPoolExecutor, wait
from concurrent.futures import TimeoutError as FutureTimeout
from dataclasses import replace
from datetime import UTC, datetime
from decimal import Decimal
from functools import partial
from typing import Any
from urllib.parse import quote, urlencode
from zoneinfo import ZoneInfo

from django.conf import settings

from ..capacity import Slot
from ..clients import cache as wtr_cache
from ..clients.base import Deadline, Spot, WeatherRun
from ..clients.factory import Clients
from ..clients.open_meteo import spot_of
from ..domain import advisories as adv
from ..domain.elevation import MAX_PASS_STEP_MI
from ..domain.geometry import encode_polyline
from ..domain.models import Checkpoint, Place, RouteGeometry, SamplePoint, WeatherSeries
from ..domain.observations import Observation
from ..domain.recommend import (
    Recommendation,
    metrics_from_summary,
    recommend,
    score_breakdown,
    summarize_route,
)
from ..domain.roads import side_road_runs
from ..domain.sampling import (
    after_dark_minutes,
    arrival_ts,
    driving_at,
    eta_ts,
    route_stops,
    sample_route,
)
from ..domain.solar import is_day
from ..domain.states import states_along
from ..domain.units import m_to_ft, rhu
from ..domain.weather_time import classify_slot, conditions_for_slot, display_extras, evaluate_checkpoint
from ..errors import ApiError, BeyondForecast, Cancelled, TooManyCheckpoints, UpstreamError
from ..holds import Holds
from ..validation import INTERVALS_MI, TripRequest
from . import flight
from . import nws as nws_service
from .alternatives import IDS, RouteSet, cached_routes, shared_starts
from .common import (
    iso_dt,
    iso_ts,
    normalized_trip,
    resolve_places,
    resolve_trip_zone,
    with_cached_timings,
    zone_at,
)
from .elevation import ELEVATION_OK, ELEVATION_UNAVAILABLE, RouteElevation, route_elevations
from .flight import Emit
from .zones import attach_zones

logger = logging.getLogger(__name__)

MAX_PLAN_CELLS = 400  # forecast spots (a spot is about 1 km wide and carries the road elevation)
TREND_FROM_H = 24  # a forecast this far ahead is a trend, not a prediction ...
OUTLOOK_FROM_H = 72  # ... and beyond this it is an outlook
FAR_DEPARTURE_H = 48
EXTRAS_GRACE_S = 1.0  # how long, in all, the model run and the pass names may keep the plan waiting
PASS_NAMES_BUDGET_S = 20.0  # the plan does not wait for it (EXTRAS_GRACE_S); the answer is cached a day
PASS_NAMES_RESERVE_S = 20.0
GAP_MESSAGE = "Some checkpoints use the nearest forecast hour because a value was missing."


def _mi(value: float) -> float:
    return float(rhu(value, "0.1"))


def _num(value: Decimal) -> float:
    return float(value)


def _spot(point: SamplePoint) -> Spot:
    return spot_of(point.lat, point.lon, point.elevation_m)


def _spots(points_by_route: list[list[SamplePoint]]) -> set[Spot]:
    return {_spot(p) for points in points_by_route for p in points}


def _sample_all(
    routes: RouteSet, interval_mi: int, departure_ts: int, elevations: Sequence[RouteElevation | None]
) -> list[list[SamplePoint]]:
    return [
        sample_route(
            route,
            interval_mi,
            departure_ts,
            elevation.profile if elevation else None,
            elevation.high_points if elevation else (),
        )
        for route, elevation in zip(routes.routes, elevations, strict=True)
    ]


def _check_budget(
    trip: TripRequest,
    routes: RouteSet,
    points_by_route: list[list[SamplePoint]],
    elevations: Sequence[RouteElevation | None],
) -> None:
    if len(_spots(points_by_route)) <= MAX_PLAN_CELLS:
        return
    allowed = []
    for interval in INTERVALS_MI:
        if interval <= trip.interval_mi:
            continue
        if len(_spots(_sample_all(routes, interval, 0, elevations))) <= MAX_PLAN_CELLS:
            allowed.append(interval)
    raise TooManyCheckpoints(trip.interval_mi, allowed)


def _lead(hours: int) -> str:
    if hours > OUTLOOK_FROM_H:
        return "outlook"
    return "trend" if hours >= TREND_FROM_H else "normal"


def _ft(meters: float | None) -> int | None:
    return None if meters is None else int(rhu(m_to_ft(meters), 1))


def _name_key(lat: float, lon: float) -> tuple[float, float]:
    return round(lat, 3) + 0.0, round(lon, 3) + 0.0


def _high_point_json(point: SamplePoint, names: dict[tuple[float, float], str]) -> dict[str, Any] | None:
    high = point.high_point
    if high is None:
        return None
    return {
        "name": high.name or names.get(_name_key(high.lat, high.lon)),
        "elevation_ft": _ft(high.elevation_m),
        "relief_ft": _ft(high.relief_m),
    }


def _checkpoint_json(cp: Checkpoint, now_ts: int, names: dict[tuple[float, float], str]) -> dict[str, Any]:
    p, w = cp.point, cp.weather
    lead_h = max(0, (p.eta_ts - now_ts) // 3600)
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
            "temp_f": w.temp_f,
            "feels_like_f": w.feels_like_f,
            "condition": w.condition,
            "visibility_mi": w.visibility_mi,
            "precip_probability": w.precip_probability,
            "freezing_level_ft": w.freezing_level_ft,
            "is_day": w.is_day,
        },
        "elevation_ft": _ft(p.elevation_m),
        "high_point": _high_point_json(p, names),
        "lead_hours": lead_h,
        "lead": _lead(lead_h),
        "advisories": list(w.advisories),
        "levels": cp.levels,
        "load_rule": cp.load_rule,
        "level": cp.level,
        "score": cp.score,
        "reasons": cp.reasons,
        "reasons_data": cp.reasons_data,
        "decider": cp.decider,
        "tz": cp.tz,
    }


def _route_base_json(
    route_id: str,
    route: RouteGeometry,
    departure_ts: int,
    shared_start: tuple[str, float] | None,
) -> dict[str, Any]:
    """What is known of a route before any weather: road, times, stops and the states it crosses."""
    return {
        "id": route_id,
        "name": route.display_name(route_id),
        "shared_start": None
        if shared_start is None
        else {"route_id": shared_start[0], "miles": shared_start[1]},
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
        "states": [
            {
                "code": span.code,
                "name": span.name,
                "from_mi": _mi(span.from_mi),
                "to_mi": _mi(span.to_mi),
                "road_info_url": span.road_info_url,
            }
            for span in states_along(route)
        ],
    }


def _route_json(
    base: dict[str, Any],
    route: RouteGeometry,
    checkpoints: list[Checkpoint],
    summary,
    recommendation: Recommendation,
    departure_ts: int,
    elevation: RouteElevation | None,
    weight_lb: int,
    now_ts: int,
    names: dict[tuple[float, float], str],
    nws_alerts: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    route_id = base["id"]
    states = base["states"]
    out: dict[str, Any] = {}
    for key, value in base.items():
        if key == "states":
            continue
        out[key] = value
        if key == "arrival_utc":
            out["arrival_tz"] = checkpoints[-1].tz if checkpoints else None
    out.update(
        {
            "rank": recommendation.rank_of(route_id),
            "recommended": route_id == recommendation.route_id,
            "summary": _summary_json(summary),
            "score_breakdown": score_breakdown(summary, route.distance_mi),
            "checkpoints": [_checkpoint_json(cp, now_ts, names) for cp in checkpoints],
            "states": states,
            "advisories": _advisories_json(checkpoints, weight_lb, route, departure_ts, names),
            "after_dark_min": after_dark_minutes(route, departure_ts),
            "elevation_profile": _profile_json(elevation),
            "high_points": _high_points_json(checkpoints, names),
            "nws_alerts": nws_alerts or [],
        }
    )
    return out


def _profile_json(elevation: RouteElevation | None) -> dict[str, Any] | None:
    """Feet every `step_mi` miles: `ft[k]` is at mile `min(k * step_mi, distance_mi)`."""
    if elevation is None:
        return None
    return {"step_mi": elevation.profile.step_mi, "ft": [_ft(m) for m in elevation.profile.meters]}


def _high_points_json(checkpoints: list[Checkpoint], names: dict[tuple[float, float], str]) -> list[dict]:
    return [
        {
            "checkpoint_index": cp.point.index,
            "mile": _mi(cp.point.mile),
            "lat": cp.point.lat,
            "lon": cp.point.lon,
            **_high_point_json(cp.point, names),  # type: ignore[dict-item]
        }
        for cp in checkpoints
        if cp.point.high_point is not None
    ]


def _advisories_json(
    checkpoints: list[Checkpoint],
    weight_lb: int,
    route: RouteGeometry,
    departure_ts: int,
    names: dict[tuple[float, float], str],
) -> list[dict[str, Any]]:
    """Runs of checkpoints under an advisory, as stretches of road (they never change a level or a score)."""
    reach = adv.stretches(checkpoints)
    found = []
    for code in (adv.ICE, adv.GUSTS, adv.LOW_VISIBILITY, adv.SNOW_ON_PASS):
        for run in adv.advisory_runs(checkpoints, code):
            first, last = checkpoints[run[0]], checkpoints[run[-1]]
            from_mi, to_mi = reach[run[0]][0], reach[run[-1]][1]
            if code == adv.ICE:
                temps = [
                    checkpoints[i].weather.temp_f for i in run if checkpoints[i].weather.temp_f is not None
                ]
                params: dict[str, Any] = {"temp_f": min(temps) if temps else None}
            elif code == adv.GUSTS:
                gusts = [checkpoints[i].weather.gust_mph or 0 for i in run]
                params = {
                    "gust_mph": max(gusts),
                    "weight_lb": weight_lb,
                    "light_load": weight_lb <= adv.LIGHT_LOAD_LB,
                }
            elif code == adv.LOW_VISIBILITY:
                seen = [
                    checkpoints[i].weather.visibility_mi
                    for i in run
                    if checkpoints[i].weather.visibility_mi is not None
                ]
                params = {"visibility_mi": min(seen) if seen else None}
            else:
                # A pass, not the 25 miles around it: the advisory covers the high point and a few miles.
                crest = next(checkpoints[i] for i in run if checkpoints[i].point.high_point is not None)
                high = crest.point.high_point
                params = {
                    "name": _high_point_json(crest.point, names)["name"] if high is not None else None,  # type: ignore[index]
                    "elevation_ft": _ft(high.elevation_m) if high is not None else None,
                }
                from_mi = max(from_mi, crest.point.mile - adv.SNOW_ON_PASS_REACH_MI)
                to_mi = min(to_mi, crest.point.mile + adv.SNOW_ON_PASS_REACH_MI)
            found.append(
                {
                    "code": code,
                    "from_mi": _mi(from_mi),
                    "to_mi": _mi(to_mi),
                    "eta_from_utc": iso_ts(first.point.eta_ts),
                    "eta_to_utc": iso_ts(last.point.eta_ts),
                    "params": params,
                }
            )
    found.extend(_side_road_advisories(route, departure_ts))
    return sorted(found, key=lambda a: (a["from_mi"], a["code"]))


MAX_SIDE_ROADS = 3


def _side_road_advisories(route: RouteGeometry, departure_ts: int) -> list[dict[str, Any]]:
    """Stretches of 20 miles or more on a US or state highway: the router is a car profile, so say so."""
    runs = sorted(side_road_runs(route.steps, route.distance_mi), key=lambda r: -r.miles)[:MAX_SIDE_ROADS]
    return [
        {
            "code": adv.NON_INTERSTATE,
            "from_mi": _mi(run.from_mi),
            "to_mi": _mi(min(run.to_mi, route.distance_mi)),
            "eta_from_utc": iso_ts(eta_ts(driving_at(route, run.from_mi), departure_ts)),
            "eta_to_utc": iso_ts(eta_ts(driving_at(route, min(run.to_mi, route.distance_mi)), departure_ts)),
            "params": {"road": run.ref, "miles": _mi(run.miles)},
        }
        for run in runs
    ]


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


def sources(clients: Clients, engine: str = "osrm") -> dict[str, str]:
    synthetic = clients.weather.source == "synthetic"
    profile = "OpenRouteService (heavy goods vehicle profile" if engine == "ors" else "OSRM (car profile"
    return {
        "routing": (
            f"{profile}, truck speed cap {settings.WTR_TRUCK_MAX_SPEED_MPH:g} mph, "
            "US Hours-of-Service breaks)"
        ),
        "geocoding": "Nominatim",
        "weather": "Synthetic demo storms" if synthetic else "Open-Meteo",
        "alerts": _alerts_source(clients, synthetic),
    }


def _alerts_source(clients: Clients, synthetic: bool) -> str:
    """Alerts with made-up storms are made up too (and, in fixture mode, some real ones recorded earlier)."""
    if not synthetic:
        return "National Weather Service (api.weather.gov)"
    if clients.mode == "fixture":
        return "Demo alerts (made up) and National Weather Service alerts recorded earlier"
    return "Demo alerts (made up)"


OUTSIDE_US_MESSAGE = (
    "Part of this trip is outside the United States. "
    "Border waits and Canadian weather alerts are not included."
)


def _outside_us(origin: Place, destination: Place) -> dict[str, Any] | None:
    """A warning when a place is known to be outside the US (typed coordinates have no country: no claim)."""
    places = [
        name
        for name, place in (("origin", origin), ("destination", destination))
        if place.country not in (None, "US")
    ]
    if not places:
        return None
    countries = sorted({p.country for p in (origin, destination) if p.country not in (None, "US")})
    return {
        "code": "outside_us",
        "message": OUTSIDE_US_MESSAGE,
        "params": {"places": places, "countries": countries},
    }


def _shared_pass(routes: list[dict[str, Any]]) -> dict[str, Any] | None:
    """A warning when every route goes over the same named pass: no alternative escapes its weather."""
    if len(routes) < 2:
        return None
    common: dict[str, int] | None = None
    for route in routes:
        named = {
            h["name"]: h["elevation_ft"] for h in route["high_points"] if h["name"] and h["elevation_ft"]
        }
        common = named if common is None else {n: e for n, e in common.items() if n in named}
        if not common:
            return None
    assert common
    name, elevation_ft = max(common.items(), key=lambda item: item[1])
    return {
        "code": "all_routes_cross_pass",
        "message": f"Every route crosses {name} ({elevation_ft:,} ft): none of them avoids its weather.",
        "params": {"name": name, "elevation_ft": elevation_ft},
    }


ELEVATION_UNAVAILABLE_MESSAGE = (
    "Road elevation could not be looked up, so mountain passes were not checked. Forecasts use the ground "
    "at each checkpoint and can miss colder, snowier weather on a high crest."
)


def _warnings(
    route_count: int,
    recommendation: Recommendation,
    gap_filled: bool,
    outside_us: dict[str, Any] | None = None,
    elevation_status: str = ELEVATION_OK,
    shared_pass: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    warnings: list[dict[str, Any]] = []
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
    if elevation_status == ELEVATION_UNAVAILABLE:
        warnings.append(
            {"code": "elevation_unavailable", "message": ELEVATION_UNAVAILABLE_MESSAGE, "params": {}}
        )
    if shared_pass is not None:
        warnings.append(shared_pass)
    if outside_us is not None:
        warnings.append(outside_us)
    return warnings


PLAN_POOL_WORKERS = 8


class _Pool:
    """The lookup pool of one build, with honest accounting.

    Every submitted lookup takes a hold on the build's places in the limits (the capacity slot and the build
    ceiling) and gives it back when it ends, however it ends (result, error, or cancelled while queued). The
    places are therefore freed only after the build returned *and* its last lookup finished, so a burst of
    requests that are opened and dropped cannot leave more threads at work than the limits allow. A lookup
    ends within the request deadline (every upstream call is bounded by it), so nothing is held for longer.
    """

    def __init__(self, slot: Slot | None) -> None:
        self._pool = ThreadPoolExecutor(max_workers=PLAN_POOL_WORKERS, thread_name_prefix="plan")
        self._slot = slot
        releases = [flight.hold_build()]
        if slot is not None:
            releases.append(slot.hold())
        self._holds = Holds(lambda: [release() for release in releases])

    def submit(self, fn: Callable[..., Any], /, *args: Any) -> Future:
        if self._slot is not None and flight.leader_cancelled(self._slot.cancelled):
            raise Cancelled()  # nobody waits for this plan: do not start more work for it
        release = self._holds.hold()
        try:
            future = self._pool.submit(fn, *args)
        except BaseException:
            release()
            raise
        future.add_done_callback(lambda _: release())
        return future

    def finish(self, *, cancel: bool) -> None:
        """The build is over. On a failure the lookups still queued are dropped; the ones already running end
        on their own (the plan does not wait for them) and fill their caches."""
        self._pool.shutdown(wait=False, cancel_futures=cancel)
        self._holds.close()


class _Events:
    """What a listener is told while a plan is built. With no listener nothing is built or sent."""

    def __init__(self, emit: Emit | None) -> None:
        self._emit = emit

    def stage(self, name: str) -> None:
        if self._emit is not None:
            self._emit({"type": "stage", "stage": name})

    def send(self, kind: str, build: Callable[[], dict[str, Any]]) -> None:
        if self._emit is not None:
            self._emit({"type": kind, **build()})


def build_plan(
    trip: TripRequest,
    clients: Clients,
    deadline: Deadline,
    emit: Emit | None = None,
    *,
    refresh: bool = False,
    plan_ttl: int = wtr_cache.TTL_PLAN_S,
    slot: Slot | None = None,
) -> dict[str, Any]:
    """The plan of a trip. `emit` hears the progress events of `/api/plan/stream` in order (it is called
    from this thread only); `refresh` skips the cached plan and writes a new one for `plan_ttl` seconds.
    `slot` is the capacity slot of the request: it stays taken until the lookups the plan left running have
    ended, and its `cancelled` event stops the build from starting more of them."""
    started = time.perf_counter()
    key = wtr_cache.plan_key(clients.mode, normalized_trip(trip))
    if not refresh:
        cached = wtr_cache.cache_get(key)
        if isinstance(cached, dict):
            return with_cached_timings(cached, started)

    def build(tee: Emit | None) -> dict[str, Any]:
        if not refresh:  # the build that ended just before this one started has left its plan in the cache
            ready = wtr_cache.cache_get(key)
            if isinstance(ready, dict):
                return with_cached_timings(ready, started)
        pool = _Pool(slot)
        try:
            body = _compute_plan(trip, clients, deadline, _Events(tee), pool, started)
        except BaseException:
            pool.finish(cancel=True)  # cancelled, timed out or failed: queued lookups are dropped
            raise
        pool.finish(cancel=False)  # an extra still running fills its cache and ends on its own
        wtr_cache.cache_set(key, body, plan_ttl)
        alias = _origin_clock_alias(trip, clients, body, deadline)
        if alias is not None and alias[0] != key:
            wtr_cache.cache_set(alias[0], alias[1], plan_ttl)
        return body

    # The key says everything that shapes the plan, so two requests with the same key want the same build.
    return flight.run(key, emit, build, max(deadline.remaining(), 1.0))


def _origin_clock_alias(
    trip: TripRequest, clients: Clients, body: dict[str, Any], deadline: Deadline
) -> tuple[str, dict[str, Any]] | None:
    """The same finished plan as it is asked once the page has the origin's clock: no zone, a local wall time.

    A departure written on a stand-in clock ("leave now" is an instant in UTC) is shown to the person on the
    origin's clock, and asking again then sends that wall time without a zone. It is the same trip, so it
    must find the plan already built. Returns (cache key, body as that request would be answered) or None.
    """
    if trip.tz is None or trip.departure_utc is None:
        return None  # already the origin-clock form (or nothing to place)
    request = body["request"]
    try:
        zone, source = zone_at(request["origin"]["lat"], request["origin"]["lon"], clients, deadline)
    except Exception:  # best effort: the plan is built and cached as asked, only the alias is lost
        logger.debug("no origin-clock alias for the plan", exc_info=True)
        return None
    local_zone = ZoneInfo(zone)
    local = trip.departure_utc.astimezone(local_zone).strftime("%Y-%m-%dT%H:%M")
    # A wall time that happens twice (clocks going back) reads as its first occurrence: no alias then.
    if (
        datetime.strptime(local, "%Y-%m-%dT%H:%M").replace(tzinfo=local_zone, fold=0).astimezone(UTC)
        != trip.departure_utc
    ):
        return None
    asked = replace(trip, tz=None, departure_utc=None, departure_local=local)
    resolved = replace(trip, tz=zone, departure_local=local, tz_source=source)
    key = wtr_cache.plan_key(clients.mode, normalized_trip(asked))
    patched = {
        **body,
        "request": {**request, "tz": zone, "tz_source": source, "departure_local": local},
        "heatmap_query": heatmap_query(resolved),
    }
    return key, patched


def _request_json(origin: Place, destination: Place, trip: TripRequest) -> dict[str, Any]:
    assert trip.departure_utc is not None
    return {
        "origin": origin.to_json(),
        "destination": destination.to_json(),
        "departure_local": trip.departure_local,
        "tz": trip.tz,
        "tz_source": trip.tz_source,
        "departure_utc": iso_dt(trip.departure_utc),
        "weight_lb": trip.weight_lb,
        "interval_mi": trip.interval_mi,
        "scenario": trip.scenario,
    }


def _compute_plan(
    trip: TripRequest,
    clients: Clients,
    deadline: Deadline,
    events: _Events,
    pool: _Pool,
    started: float,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    # The model run time needs nothing from the trip: ask for it now, it is read at the end.
    run_task = pool.submit(clients.weather.run_info, deadline)
    events.stage("geocode")
    origin, destination = resolve_places(trip, clients.geocoder, deadline)
    events.send("places", lambda: {"origin": origin.to_json(), "destination": destination.to_json()})
    t_geocode = time.perf_counter()

    # The origin's clock (it reads the departure) comes from its forecast: asked for while the routes are.
    zone_task = pool.submit(resolve_trip_zone, trip, origin, clients, deadline)

    def primary_found(primary: RouteGeometry) -> None:
        zone_task.result()  # a departure outside the window fails here, before any detour is asked for
        events.send("preview", lambda: {"route": _preview_json(primary)})

    events.stage("routing")
    route_set = cached_routes(trip, origin, destination, clients, deadline, primary_found)
    trip = zone_task.result()
    t_routing = time.perf_counter()

    assert trip.departure_utc is not None
    departure_ts = int(trip.departure_utc.timestamp())
    now_ts = int(clients.clock.now().timestamp())
    ids = IDS[: len(route_set.routes)]
    starts = shared_starts(route_set.routes)
    bases = []
    for position, (route_id, route) in enumerate(zip(ids, route_set.routes, strict=True)):
        start = starts[position]
        shared = None if start is None else (IDS[start[0]], _mi(start[1]))
        bases.append(_route_base_json(route_id, route, departure_ts, shared))
    events.send(
        "routes",
        lambda: {"request": _request_json(origin, destination, trip), "routes": bases},
    )

    # The NWS alerts need only the routes and the departure: they are asked for while the elevation is.
    alerts_task = pool.submit(_collect_alerts, route_set, departure_ts, clients, deadline)
    observed_task = pool.submit(nws_service.observed_now, _ends(route_set.routes[0]), clients.nws, deadline)

    events.stage("elevation")
    elevations, elevation_status = route_elevations(route_set.routes, clients, deadline)
    t_elevation = time.perf_counter()
    events.send(
        "elevation",
        lambda: {
            "status": _elevation_meta(elevation_status, elevations),
            "routes": [
                {"route_id": route_id, "elevation_profile": _profile_json(elevation)}
                for route_id, elevation in zip(ids, elevations, strict=True)
            ],
        },
    )
    points_by_route = _sample_all(route_set, trip.interval_mi, departure_ts, elevations)
    _check_budget(trip, route_set, points_by_route, elevations)

    events.stage("weather")
    names_task = pool.submit(_pass_names, clients, _crests_of(points_by_route), deadline)
    needs = _submit_weather(pool, clients, points_by_route, deadline)
    series: dict[Spot, WeatherSeries] = {}
    evaluated: list[list[Checkpoint]] = []
    summaries = []
    pending: UpstreamError | None = None
    for route_id, route, points, futures in zip(ids, route_set.routes, points_by_route, needs, strict=True):
        for future in futures:
            series.update(future.result())
        checkpoints, failure = _evaluate_route(points, series, trip.weight_lb)
        pending = pending or failure
        checkpoints = attach_zones([checkpoints], lambda point: series[_spot(point)])[0]
        evaluated.append(checkpoints)
        summary = summarize_route(checkpoints, route.distance_mi)
        summaries.append(summary)
        if failure is None:
            events.send(
                "route_weather",
                partial(_route_weather_json, route_id, route, checkpoints, summary, now_ts),
            )
    if pending is not None:
        raise pending
    t_weather = time.perf_counter()

    events.stage("alerts")
    alerts = alerts_task.result()
    observed = observed_task.result()
    # The extras get a short grace after the forecast arrives. A slow one is not waited for: it goes on in
    # its thread and fills its cache, so the next plan of the same trip has it.
    wait([run_task, names_task], timeout=EXTRAS_GRACE_S)
    run = _within(run_task, 0, None)
    names = _within(names_task, 0, {})
    t_alerts = time.perf_counter()
    found_by_route = [
        [
            nws_service.alert_json(
                entry, nws_service.tz_for_mile(checkpoints, (entry.from_mi + entry.to_mi) / 2, trip.tz)
            )
            for entry in alerts.per_route[position]
        ]
        for position, checkpoints in enumerate(evaluated)
    ]
    events.send(
        "alerts",
        lambda: {
            "nws": nws_service.meta_json(alerts),
            "routes": [
                {"route_id": rid, "nws_alerts": found} for rid, found in zip(ids, found_by_route, strict=True)
            ],
        },
    )

    events.stage("ranking")
    metrics = [
        metrics_from_summary(route_id, summary, route.duration_s, route.distance_mi)
        for route_id, route, summary in zip(ids, route_set.routes, summaries, strict=True)
    ]
    recommendation = recommend(metrics)
    routes_json = [
        _route_json(
            base,
            route,
            checkpoints,
            summary,
            recommendation,
            departure_ts,
            elevation,
            trip.weight_lb,
            now_ts,
            names,
            found,
        )
        for base, route, checkpoints, summary, elevation, found in zip(
            bases, route_set.routes, evaluated, summaries, elevations, found_by_route, strict=True
        )
    ]

    gap_filled = any(cp.weather.filled for checkpoints in evaluated for cp in checkpoints)
    done = time.perf_counter()
    return {
        "request": _request_json(origin, destination, trip),
        "routes": routes_json,
        "conditions_now": _conditions_now(evaluated[0], series, now_ts, trip.weight_lb, observed),
        "recommendation": {
            "route_id": recommendation.route_id,
            "reason_code": recommendation.reason_code,
            "reason": recommendation.reason,
            "reason_data": recommendation.reason_data,
            "avoids_no_travel": recommendation.avoids_no_travel,
            "ranking": list(recommendation.ranking),
        },
        "warnings": _warnings(
            len(route_set.routes),
            recommendation,
            gap_filled,
            _outside_us(origin, destination),
            elevation_status,
            _shared_pass(routes_json),
        ),
        "heatmap_query": heatmap_query(trip),
        "meta": {
            "mode": clients.mode,
            "weather_source": clients.weather.source,
            "generated_at": iso_dt(clients.clock.now()),
            "sources": sources(clients, route_set.engine),
            "routing_engine": route_set.engine,
            "nws": nws_service.meta_json(alerts),
            "elevation": _elevation_meta(elevation_status, elevations),
            "weather_run_utc": None if run is None else iso_ts(run.init_ts),
            "weather_model": _weather_model(clients, run),
            "hrrr_until_utc": _hrrr_until(clients, run),
            "fetched_at": _fetched_at(series),
            "departure_lead_h": _departure_lead_h(departure_ts, now_ts),
            "far_departure": _departure_lead_h(departure_ts, now_ts) > FAR_DEPARTURE_H,
            "timings_ms": {
                "geocode": round((t_geocode - t0) * 1000),
                "routing": round((t_routing - t_geocode) * 1000),
                "elevation": round((t_elevation - t_routing) * 1000),
                "weather": round((t_weather - t_elevation) * 1000),
                "alerts": round((t_alerts - t_weather) * 1000),
                "total": round((done - started) * 1000),
            },
        },
    }


def _route_weather_json(
    route_id: str, route: RouteGeometry, checkpoints: list[Checkpoint], summary, now_ts: int
) -> dict[str, Any]:
    """One route judged: its checkpoints and verdict, before the pass names and the alerts are in."""
    return {
        "route_id": route_id,
        "arrival_tz": checkpoints[-1].tz if checkpoints else None,
        "summary": _summary_json(summary),
        "score_breakdown": score_breakdown(summary, route.distance_mi),
        "checkpoints": [_checkpoint_json(cp, now_ts, {}) for cp in checkpoints],
    }


def _preview_json(route: RouteGeometry) -> dict[str, Any]:
    """The first route the router returned, before the other options are looked for."""
    return {
        "distance_mi": _mi(route.distance_mi),
        "duration_s": route.duration_s,
        "geometry": encode_polyline(route.coords),
    }


def _summary_json(summary) -> dict[str, Any]:
    return {
        "miles_by_level": summary.miles_by_level,
        "avg_risk": summary.avg_risk,
        "max_level": summary.max_level,
        "checkpoint_count": summary.checkpoint_count,
    }


HRRR_SHORT_RUN_H = 18  # hourly runs look 18 hours ahead; the runs at 00, 06, 12 and 18 UTC look 48
HRRR_LONG_RUN_H = 48


def _weather_model(clients: Clients, run: WeatherRun | None) -> str | None:
    if clients.weather.source == "synthetic":
        return "Demo"  # made-up storms: never named after a real model
    return None if run is None else "HRRR"


def _hrrr_until(clients: Clients, run: WeatherRun | None) -> str | None:
    """When the HRRR run stops: after it Open-Meteo's `best_match` answers from a coarser model."""
    if run is None or clients.weather.source == "synthetic":
        return None
    if run.end_ts is not None:
        return iso_ts(run.end_ts)
    hours = HRRR_LONG_RUN_H if (run.init_ts // 3600) % 6 == 0 else HRRR_SHORT_RUN_H
    return iso_ts(run.init_ts + hours * 3600)


def _elevation_meta(status: str, elevations: Sequence[RouteElevation | None]) -> str:
    """`ok`, `unavailable` (asked, not had), `off`, or `profile_only` (a trip too long for pass search)."""
    if status == ELEVATION_OK and any(
        e is not None and e.profile.step_mi > MAX_PASS_STEP_MI for e in elevations
    ):
        return "profile_only"
    return status


def _collect_alerts(route_set: RouteSet, departure_ts: int, clients: Clients, deadline: Deadline):
    """NWS alerts for the routes; whatever goes wrong, the plan carries on without them."""
    try:
        return nws_service.collect(route_set.routes, departure_ts, clients.nws, deadline)
    except Exception:
        logger.exception("nws alerts failed; the plan carries on without them")
        return nws_service.unavailable(len(route_set.routes))


def _departure_lead_h(departure_ts: int, now_ts: int) -> int:
    return max(0, (departure_ts - now_ts) // 3600)


def _fetched_at(series: dict[Spot, WeatherSeries]) -> str | None:
    """When the oldest forecast series of this plan was fetched (a cached series keeps its own time)."""
    stamps = [s.fetched_ts for s in series.values() if s.fetched_ts]
    return iso_ts(min(stamps)) if stamps else None


def _ends(route: RouteGeometry) -> list[tuple[float, float]]:
    """Where the trip starts and ends, as (lat, lon): the places whose weather "now" is shown."""
    return [route.coords[0], route.coords[-1]]


def _conditions_now(
    checkpoints: list[Checkpoint],
    series: dict[Spot, WeatherSeries],
    now_ts: int,
    weight_lb: int,
    observed: Sequence[Observation | None] = (None, None),
) -> dict[str, Any]:
    """Origin and destination right now: a station's report when there is a fresh one, else the forecast.

    The forecast is the hour that contains "now" in the series of the first and last checkpoint of route A.
    A model grid can be several degrees off a mountain town or a basin; a thermometer is not.
    """

    def at(cp: Checkpoint, report: Observation | None) -> dict[str, Any] | None:
        point = cp.point
        if report is not None:
            return {
                "time_utc": iso_ts(report.observed_ts - report.observed_ts % 60),
                "source": "observed",
                "station": report.station,
                "temp_f": report.temp_f,
                "feels_like_f": report.feels_like_f,
                "condition": report.condition,
                "visibility_mi": report.visibility_mi,
                "wind_mph": report.wind_mph,
                "gust_mph": report.gust_mph,
                "is_day": is_day(point.lat, point.lon, now_ts),
            }
        try:
            raw = conditions_for_slot(series[_spot(point)], now_ts)
        except ApiError:  # the series does not reach back to now, or has a hole: say nothing
            return None
        c = classify_slot(raw, weight_lb)
        extras = display_extras(raw)
        return {
            "time_utc": iso_ts(raw.slot_ts),
            "source": "forecast",
            "station": None,
            "temp_f": extras["temp_f"],
            "feels_like_f": extras["feels_like_f"],
            "condition": extras["condition"],
            "visibility_mi": extras["visibility_mi"],
            "wind_mph": c.wind_mph,
            "gust_mph": c.gust_mph,
            "is_day": is_day(point.lat, point.lon, now_ts),
        }

    if not checkpoints:
        return {"origin": None, "destination": None}
    first, last = (list(observed) + [None, None])[:2]
    return {"origin": at(checkpoints[0], first), "destination": at(checkpoints[-1], last)}


def _crests_of(points_by_route: list[list[SamplePoint]]) -> list[tuple[float, float]]:
    return sorted(
        {
            _name_key(p.high_point.lat, p.high_point.lon)
            for points in points_by_route
            for p in points
            if p.high_point is not None
        }
    )


def _submit_weather(
    pool: _Pool, clients: Clients, points_by_route: list[list[SamplePoint]], deadline: Deadline
) -> list[list[Future]]:
    """One forecast request per route, all at once; a spot that routes share is asked for by the first.

    Returns, for each route, the futures it must wait for (its own and those of the routes it shares spots
    with), so a route can be judged as soon as its own forecast is in.
    """
    owner: dict[Spot, Future] = {}
    needs: list[list[Future]] = []
    for points in points_by_route:
        spots = sorted({_spot(p) for p in points})
        fresh = [spot for spot in spots if spot not in owner]
        if fresh:
            future = pool.submit(clients.weather.spot_series, fresh, deadline)
            owner.update(dict.fromkeys(fresh, future))
        needs.append(list(dict.fromkeys(owner[spot] for spot in spots)))
    return needs


def _within(task: Future, seconds: float, default: Any) -> Any:
    try:
        return task.result(timeout=seconds)
    except FutureTimeout:
        return default


def _pass_names(
    clients: Clients, crests: list[tuple[float, float]], deadline: Deadline
) -> dict[tuple[float, float], str]:
    if not crests or clients.passes is None:
        return {}
    budget = min(PASS_NAMES_BUDGET_S, deadline.remaining() - PASS_NAMES_RESERVE_S)
    if budget < 3.0:
        return {}
    try:
        return clients.passes.names(crests, Deadline(clients.clock, budget))
    except ApiError as error:
        logger.warning("pass names unavailable (%s); high points stay unnamed", error.code)
        return {}


def _evaluate_route(
    points: list[SamplePoint], series: dict[Spot, WeatherSeries], weight_lb: int
) -> tuple[list[Checkpoint], UpstreamError | None]:
    """Classify the checkpoints of one route. A missing-value gap is returned (the plan fails with it after
    every route was judged); `beyond_forecast` is raised at once, so it wins whatever the order."""
    failure: UpstreamError | None = None
    checkpoints: list[Checkpoint] = []
    for point in points:
        try:
            checkpoints.append(evaluate_checkpoint(point, series[_spot(point)], weight_lb))
        except BeyondForecast:
            raise
        except UpstreamError as error:
            failure = failure or error
    return checkpoints, failure
