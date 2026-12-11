"""HTTP only: parse -> service -> JSON, or an ApiError that the middleware turns into the error shape."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from functools import wraps

from django.conf import settings
from django.http import HttpRequest, HttpResponse, JsonResponse

from .clients import factory
from .clients.base import Deadline
from .errors import MethodNotAllowed, NotFound
from .services import heatmap as heatmap_service
from .services import plan as plan_service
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

ATTRIBUTION = (
    "Weather data by Open-Meteo.com (CC BY 4.0) · Alerts by the US National Weather Service · "
    "Routing by OSRM · Geocoding by Nominatim · Map data © OpenStreetMap contributors"
)
EXAMPLES = (
    {
        "label": "Denver → Salt Lake City",
        "origin": "Denver, CO",
        "destination": "Salt Lake City, UT",
        "tz": "America/Denver",
        "scenario": "live",
    },
    {
        "label": "Chicago → Minneapolis",
        "origin": "Chicago, IL",
        "destination": "Minneapolis, MN",
        "tz": "America/Chicago",
        "scenario": "live",
    },
    {
        "label": "Demo storm: Denver → Salt Lake City",
        "origin": "Denver, CO",
        "destination": "Salt Lake City, UT",
        "tz": "America/Denver",
        "scenario": "demo",
    },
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
            "weight_lb": {"min": 0, "max": WEIGHT_MAX_LB, "default": 35000},
            "heatmap_max_hour": HEATMAP_MAX_HOUR,
            "examples": examples,
            "attribution": ATTRIBUTION,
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
    body = plan_service.build_plan(trip, clients, deadline)
    return json_response(body, cache_control=PLAN_CACHE_CONTROL)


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
