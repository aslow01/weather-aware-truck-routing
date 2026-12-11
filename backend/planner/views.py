"""HTTP only: parse -> service -> JSON, or an ApiError that the middleware turns into the error shape."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from functools import wraps

from django.conf import settings
from django.http import HttpRequest, HttpResponse, JsonResponse, StreamingHttpResponse

from . import capacity, streaming
from .clients import factory
from .clients.base import Deadline
from .errors import MethodNotAllowed, NotFound
from .examples import DEFAULT_WEIGHT_LB, EXAMPLES
from .services import heatmap as heatmap_service
from .services import plan as plan_service
from .services import prewarm as prewarm_service
from .services import stops as stops_service
from .validation import (
    DEFAULT_INTERVAL_MI,
    INTERVALS_MI,
    MAX_DAYS_AHEAD,
    PLAN_LOWER_HOURS,
    WEIGHT_MAX_LB,
    parse_stops_request,
    parse_trip_request,
)

ORS_CREDIT = " · Truck routing by openrouteservice.org by HeiGIT"
ATTRIBUTION = (
    "Weather data by Open-Meteo.com (CC BY 4.0) · Alerts by the US National Weather Service · "
    "Routing by OSRM · Geocoding by Nominatim · Map data © OpenStreetMap contributors"
)
HEATMAP_MAX_HOUR = 48
PLAN_CACHE_CONTROL = "private, max-age=300"
STOPS_CACHE_CONTROL = "private, max-age=900"


def get_only(view):
    @wraps(view)
    def wrapper(request: HttpRequest, *args, **kwargs):
        if request.method not in ("GET", "HEAD"):  # Django drops the body of a HEAD response
            raise MethodNotAllowed()
        return view(request, *args, **kwargs)

    return wrapper


def json_response(payload: dict, *, cache_control: str | None = None) -> JsonResponse:
    response = JsonResponse(
        payload,
        json_dumps_params={"ensure_ascii": False, "separators": (",", ":")},
        content_type="application/json; charset=utf-8",
    )
    if cache_control:
        response["Cache-Control"] = cache_control
    return response


def iso_utc(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _ceil_minute(moment: datetime) -> datetime:
    floored = moment.replace(second=0, microsecond=0)
    return floored if floored == moment else floored + timedelta(minutes=1)


@get_only
def health(request: HttpRequest) -> JsonResponse:
    return json_response({"status": "ok", "mode": settings.WTR_MODE})


@get_only
def config(request: HttpRequest) -> JsonResponse:
    clients = factory.build_clients(settings.WTR_MODE)
    now = clients.clock.now().replace(microsecond=0)
    lower = now - timedelta(hours=PLAN_LOWER_HOURS)
    upper = now + timedelta(days=MAX_DAYS_AHEAD)
    examples = [e for e in EXAMPLES if not (clients.mode == "fixture" and e["scenario"] == "demo")]
    return json_response(
        {
            "now_utc": iso_utc(now),
            "mode": clients.mode,
            "intervals_mi": list(INTERVALS_MI),
            "default_interval_mi": DEFAULT_INTERVAL_MI,
            "departure_window_utc": {
                "min": iso_utc(_ceil_minute(lower)),
                "max": iso_utc(upper.replace(second=0)),
            },
            "weight_lb": {"min": 0, "max": WEIGHT_MAX_LB, "default": DEFAULT_WEIGHT_LB},
            "heatmap_max_hour": HEATMAP_MAX_HOUR,
            "examples": examples,
            "attribution": ATTRIBUTION + (ORS_CREDIT if settings.WTR_ORS_API_KEY else ""),
        }
    )


def _trip(request: HttpRequest, endpoint: str):
    clients = factory.build_clients(settings.WTR_MODE)
    trip = parse_trip_request(request.GET, clients.clock.now(), endpoint)  # type: ignore[arg-type]
    clients = factory.for_scenario(clients, trip.scenario)
    return trip, clients, Deadline(clients.clock, settings.WTR_REQUEST_DEADLINE_S)


@get_only
def plan(request: HttpRequest) -> JsonResponse:
    trip, clients, deadline = _trip(request, "plan")
    slot = capacity.acquire()  # the same limit as the stream: a plan is the same work either way
    try:
        body = plan_service.build_plan(trip, clients, deadline, slot=slot)
    finally:
        slot.release()
    return json_response(body, cache_control=PLAN_CACHE_CONTROL)


@get_only
def plan_stream(request: HttpRequest) -> HttpResponse:
    """The same plan as `/api/plan`, as NDJSON events while it is built.

    A request that fails validation answers with the usual JSON error and status, before any event.
    """
    trip, clients, deadline = _trip(request, "plan")
    slot = None
    if request.method == "HEAD":
        source: Iterator[dict] = iter(())
    else:
        slot = capacity.acquire()  # before the thread exists: a full server answers 503 `busy` at once
        source = streaming.events(
            lambda emit: plan_service.build_plan(trip, clients, deadline, emit, slot=slot),
            settings.WTR_REQUEST_DEADLINE_S,
            slot,
        )
    accepts_gzip = "gzip" in request.headers.get("Accept-Encoding", "")
    response = StreamingHttpResponse(
        streaming.lines(source, accepts_gzip), content_type=streaming.CONTENT_TYPE
    )
    if slot is not None:
        response._resource_closers.append(slot.close)  # run when the server closes the response
    response["Cache-Control"] = "no-store"
    response["X-Accel-Buffering"] = "no"  # a proxy in front must pass each event on as it comes
    response["Vary"] = "Accept-Encoding"
    if accepts_gzip:
        response["Content-Encoding"] = "gzip"  # set here, so the buffering middleware leaves it alone
    return response


@get_only
def prewarm(request: HttpRequest) -> JsonResponse:
    """Plan the example trips in the background. Takes no input; honored once every five minutes."""
    status, wait = prewarm_service.start()
    body: dict = {"status": status, "next_in_s": round(wait)}
    return json_response(body, cache_control="no-store")


@get_only
def heatmap(request: HttpRequest) -> JsonResponse:
    trip, clients, deadline = _trip(request, "heatmap")
    body = heatmap_service.build_heatmap(trip, clients, deadline)
    return json_response(body, cache_control=PLAN_CACHE_CONTROL)


@get_only
def stops(request: HttpRequest) -> JsonResponse:
    clients = factory.build_clients(settings.WTR_MODE)
    stops_request = parse_stops_request(request.GET)
    deadline = Deadline(clients.clock, settings.WTR_STOPS_DEADLINE_S)
    body = stops_service.build_stops(stops_request, clients, deadline)
    return json_response(body, cache_control=STOPS_CACHE_CONTROL)


def api_not_found(request: HttpRequest, *args, **kwargs):
    raise NotFound()


def frontend_missing(request: HttpRequest) -> HttpResponse:
    if request.method not in ("GET", "HEAD"):
        return HttpResponse(status=405)
    return HttpResponse(
        "Frontend not built. Run npm run build in frontend/.", content_type="text/plain; charset=utf-8"
    )
