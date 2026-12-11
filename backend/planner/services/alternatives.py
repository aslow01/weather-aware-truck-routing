"""Three route options: the primary OSRM call, filters, waypoint detours and naming."""

from __future__ import annotations

import pickle
import zlib
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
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
    shared_start_mi,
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
MIN_SHARED_FRACTION = 0.70  # distinctness filter: an option this much like another is not a new choice
MIN_NUMBERED_SHARE = 0.50  # an alternative needs at least this much of its miles on numbered highways
MIN_SHARED_START_MI = 10.0  # a shared start shorter than this is just leaving the city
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
    engine: str = "osrm"  # which router drew them: `osrm`, or `ors` (heavy goods vehicle profile)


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


def _plausible_in_north_america(place: Place) -> bool:
    return 14.0 <= place.lat <= 72.0 and -180.0 <= place.lon <= -50.0


def _no_segment(trip: TripRequest, error: NoSegment, origin: Place, destination: Place) -> NoRoadNear:
    which = {0: "origin", 1: "destination"}
    names = [which[i] for i in error.indexes if i in which]
    if not names:
        # The router did not say which end it refused (it does not for coordinates like 0,0). Blame the
        # end that is not on this continent; only when both look fine, or neither does, blame both.
        far = [
            n
            for n, p in (("origin", origin), ("destination", destination))
            if not _plausible_in_north_america(p)
        ]
        names = far if len(far) == 1 else ["origin", "destination"]
    inputs = {"origin": trip.origin, "destination": trip.destination}
    return NoRoadNear({n: (inputs[n].query, inputs[n].coords is not None) for n in names})


def _on_numbered_roads(candidate: RouteGeometry) -> bool:
    """Alternatives that leave the Interstate, US and state routes for county and farm roads are dropped.

    The public OSRM server only has a car profile, so it happily sends a truck over a farm road to make a
    "different" route. Judged on the step references; a route without steps is not judged.
    """
    share = candidate.numbered_share
    return share is None or share >= MIN_NUMBERED_SHARE


def shared_starts(routes: tuple[RouteGeometry, ...]) -> list[tuple[int, float] | None]:
    """For each route, the earlier route it follows longest from the start and for how many miles.

    `None` for the first route and for a split within the first 10 miles. The index is the position in
    `routes` of the route that is followed.
    """
    indexes = [corridor_cells(r.coords, r.cum_mi) for r in routes]
    result: list[tuple[int, float] | None] = []
    for position, route in enumerate(routes):
        best: tuple[int, float] | None = None
        for other in range(position):
            miles = shared_start_mi(route.coords, route.cum_mi, indexes[other])
            if miles >= MIN_SHARED_START_MI and (best is None or miles > best[1]):
                best = (other, miles)
        result.append(best)
    return result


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
    if accepted and not _on_numbered_roads(candidate):
        return False
    for index in indexes:
        if shared_fraction(candidate.coords, candidate.cum_mi, index) >= MIN_SHARED_FRACTION:
            return False
    accepted.append(candidate)
    indexes.append(corridor_cells(candidate.coords, candidate.cum_mi))
    return True


def _detour_batches(router) -> int:
    """How many detour requests may be in flight at once: a router behind a 1 request a second throttle
    (the public OSRM server) gains nothing from parallel calls and says 1."""
    return max(1, int(getattr(router, "detour_parallelism", 1)))


def find_routes(
    trip: TripRequest,
    origin: Place,
    destination: Place,
    router,
    deadline: Deadline,
    on_primary: Callable[[RouteGeometry], None] | None = None,
) -> RouteSet:
    """Accepted routes of a trip. `on_primary` is told of the first route as soon as the router has it."""
    cap = settings.WTR_TRUCK_MAX_SPEED_MPH
    points = [(origin.lat, origin.lon), (destination.lat, destination.lon)]
    try:
        response = router.route(points, True, deadline)
    except NoSegment as error:
        raise _no_segment(trip, error, origin, destination) from None
    _check_snap(response, trip)

    parsed = [parse_route(raw, max_speed_mph=cap) for raw in response.routes]
    primary = parsed[0]
    if primary.distance_mi < MIN_ROUTE_MI:
        raise SameLocation()
    if primary.distance_mi > MAX_ROUTE_MI:
        raise RouteTooLong()
    if on_primary is not None:
        on_primary(primary)
    t_ref = min(route.duration_s for route in parsed)

    accepted = [primary]
    indexes = [corridor_cells(primary.coords, primary.cum_mi)]
    for alternative in parsed[1:]:
        if len(accepted) >= WANTED_ROUTES:
            break
        _try_accept(alternative.with_source("osrm_alternative"), accepted, indexes, t_ref)

    straight_mi = haversine_mi(origin.lat, origin.lon, destination.lat, destination.lon)
    # Detours go to the engine that drew the primary route, so one trip never mixes two engines.
    detour_router = router.for_engine(response.engine) if hasattr(router, "for_engine") else router
    parallel = _detour_batches(detour_router)

    def ask(detour) -> RouteResponse | None:
        fraction, side, factor = detour
        via = detour_waypoint(primary.coords, primary.cum_mi, straight_mi, fraction, side, factor)
        try:
            return detour_router.route([points[0], via, points[1]], False, deadline)
        except (RouteNotFound, NoSegment, UpstreamError, UpstreamTimeout):
            return None  # a failed detour is skipped and still counts

    remaining = list(DETOURS)
    while remaining and len(accepted) < WANTED_ROUTES and deadline.allows_detour():
        # A batch is as large as the routes still missing, so it never asks for more than a one-by-one
        # search would have needed if every answer is accepted (and the answers are judged in list order).
        batch = remaining[: min(parallel, WANTED_ROUTES - len(accepted))]
        del remaining[: len(batch)]
        if len(batch) == 1:
            answers = [ask(batch[0])]
        else:
            with ThreadPoolExecutor(max_workers=len(batch)) as pool:
                answers = list(pool.map(ask, batch))
        for answer in answers:
            if answer is None or len(accepted) >= WANTED_ROUTES:
                continue
            candidate = parse_route(answer.routes[0], max_speed_mph=cap, source="via_waypoint")
            _try_accept(candidate, accepted, indexes, t_ref)

    # Sort by duration (ties: length, then acceptance order); `sorted` is stable.
    order = sorted(accepted, key=lambda r: (r.duration_s, r.distance_mi))
    return RouteSet(tuple(order), response.engine)


def cached_routes(
    trip: TripRequest,
    origin: Place,
    destination: Place,
    clients,
    deadline: Deadline,
    on_primary: Callable[[RouteGeometry], None] | None = None,
) -> RouteSet:
    """Accepted routes of a trip, cached for one hour (compressed: full-resolution geometry is large).

    A set that the preferred engine could not draw (the heavy-vehicle router was down and OSRM stood in)
    is kept for two minutes only, so the better routes come back as soon as the engine does.
    """
    wanted = getattr(clients.router, "preferred_engine", "osrm")
    key = wtr_cache.routes_key(
        clients.mode, [(origin.lat, origin.lon), (destination.lat, destination.lon)], wanted
    )
    blob = wtr_cache.cache_get(key)
    if isinstance(blob, bytes):
        try:
            return pickle.loads(zlib.decompress(blob))  # noqa: S301 (our own cache, never user data)
        except (zlib.error, pickle.UnpicklingError, EOFError, AttributeError):
            pass
    routes = find_routes(trip, origin, destination, clients.router, deadline, on_primary)
    ttl = wtr_cache.TTL_ROUTES_S if routes.engine == wanted else wtr_cache.TTL_ROUTES_FALLBACK_S
    wtr_cache.cache_set(key, zlib.compress(pickle.dumps(routes), 1), ttl)
    return routes
