"""Three route options: the primary OSRM call, filters, waypoint detours and naming."""

from __future__ import annotations

import pickle
import zlib
from dataclasses import dataclass

from django.conf import settings

from ..clients import cache as wtr_cache
from ..clients.base import Deadline, NoSegment, RouteResponse
from ..domain.geometry import (
    SampleIndex,
    corridor_cells,
    detour_waypoint,
    haversine_mi,
    revisit_fraction,
    shared_fraction,
)
from ..domain.models import Place, RouteGeometry
from ..domain.sampling import parse_route
from ..errors import (
    NoRoadNear,
    RouteNotFound,
    RouteTooLong,
    SameLocation,
    UpstreamError,
    UpstreamTimeout,
)
from ..validation import TripRequest

MAX_SNAP_M = 8046.72  # 5 miles
MIN_ROUTE_MI = 1.0
MAX_ROUTE_MI = 3000.0
MAX_TIME_RATIO = 1.5  # reasonable-time filter: compared on trip time with Hours-of-Service stops
MAX_REVISIT_FRACTION = 0.03  # spur filter
MIN_SHARED_FRACTION = 0.80  # distinctness filter
WANTED_ROUTES = 3

# (fraction of the primary length, side, offset factor k)
DETOURS = (
    (0.50, "left", 0.12),
    (0.50, "right", 0.12),
    (0.50, "left", 0.25),
    (0.50, "right", 0.25),
    (0.33, "left", 0.18),
    (0.67, "right", 0.18),
)

IDS = ("A", "B", "C")


@dataclass(frozen=True)
class RouteSet:
    """Accepted routes sorted by duration; `routes[i]` has id `IDS[i]`."""

    routes: tuple[RouteGeometry, ...]


def _check_snap(response: RouteResponse, trip: TripRequest) -> None:
    if len(response.snap_m) < 2:
        return
    far = {}
    if response.snap_m[0] > MAX_SNAP_M:
        far["origin"] = (trip.origin.query, trip.origin.coords is not None)
    if response.snap_m[-1] > MAX_SNAP_M:
        far["destination"] = (trip.destination.query, trip.destination.coords is not None)
    if far:
        raise NoRoadNear(far)


def _no_segment(trip: TripRequest, error: NoSegment) -> NoRoadNear:
    which = {0: "origin", 1: "destination"}
    names = [which[i] for i in error.indexes if i in which] or ["origin", "destination"]
    inputs = {"origin": trip.origin, "destination": trip.destination}
    return NoRoadNear({n: (inputs[n].query, inputs[n].coords is not None) for n in names})


def _try_accept(
    candidate: RouteGeometry,
    accepted: list[RouteGeometry],
    indexes: list[SampleIndex],
    t_ref: float,
) -> bool:
    """Length, time, spur and distinctness filters, cheapest first (parseable is `parse_route` succeeding)."""
    if not MIN_ROUTE_MI <= candidate.distance_mi <= MAX_ROUTE_MI:
        return False
    if candidate.duration_s > MAX_TIME_RATIO * t_ref:
        return False
    if revisit_fraction(candidate.coords, candidate.cum_mi) > MAX_REVISIT_FRACTION:
        return False
    for index in indexes:
        if shared_fraction(candidate.coords, candidate.cum_mi, index) >= MIN_SHARED_FRACTION:
            return False
    accepted.append(candidate)
    indexes.append(corridor_cells(candidate.coords, candidate.cum_mi))
    return True


def find_routes(trip: TripRequest, origin: Place, destination: Place, router, deadline: Deadline) -> RouteSet:
    cap = settings.WTR_TRUCK_MAX_SPEED_MPH
    points = [(origin.lat, origin.lon), (destination.lat, destination.lon)]
    try:
        response = router.route(points, True, deadline)
    except NoSegment as error:
        raise _no_segment(trip, error) from None
    _check_snap(response, trip)

    parsed = [parse_route(raw, max_speed_mph=cap) for raw in response.routes]
    primary = parsed[0]
    if primary.distance_mi < MIN_ROUTE_MI:
        raise SameLocation()
    if primary.distance_mi > MAX_ROUTE_MI:
        raise RouteTooLong()
    t_ref = min(route.duration_s for route in parsed)

    accepted = [primary]
    indexes = [corridor_cells(primary.coords, primary.cum_mi)]
    for alternative in parsed[1:]:
        if len(accepted) >= WANTED_ROUTES:
            break
        _try_accept(alternative.with_source("osrm_alternative"), accepted, indexes, t_ref)

    straight_mi = haversine_mi(origin.lat, origin.lon, destination.lat, destination.lon)
    for fraction, side, factor in DETOURS:
        if len(accepted) >= WANTED_ROUTES or not deadline.allows_detour():
            break
        via = detour_waypoint(primary.coords, primary.cum_mi, straight_mi, fraction, side, factor)
        try:
            detour = router.route([points[0], via, points[1]], False, deadline)
        except (RouteNotFound, NoSegment, UpstreamError, UpstreamTimeout):
            continue  # a failed detour is skipped and still counts
        candidate = parse_route(detour.routes[0], max_speed_mph=cap, source="via_waypoint")
        _try_accept(candidate, accepted, indexes, t_ref)

    # Sort by duration (ties: length, then acceptance order); `sorted` is stable.
    order = sorted(accepted, key=lambda r: (r.duration_s, r.distance_mi))
    return RouteSet(tuple(order))


def cached_routes(
    trip: TripRequest, origin: Place, destination: Place, clients, deadline: Deadline
) -> RouteSet:
    """Accepted routes of a trip, cached for one hour (compressed: full-resolution geometry is large)."""
    key = wtr_cache.routes_key(clients.mode, [(origin.lat, origin.lon), (destination.lat, destination.lon)])
    blob = wtr_cache.cache_get(key)
    if isinstance(blob, bytes):
        try:
            return pickle.loads(zlib.decompress(blob))  # noqa: S301 (our own cache, never user data)
        except (zlib.error, pickle.UnpicklingError, EOFError, AttributeError):
            pass
    routes = find_routes(trip, origin, destination, clients.router, deadline)
    wtr_cache.cache_set(key, zlib.compress(pickle.dumps(routes), 1), wtr_cache.TTL_ROUTES_S)
    return routes
