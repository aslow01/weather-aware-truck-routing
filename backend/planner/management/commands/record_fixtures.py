"""Record geocodes, OSRM answers and Overpass searches of the two example trips from the live services.

Run once: `uv run python manage.py record_fixtures`. Weather is synthetic, so only Nominatim, OSRM and
Overpass are called: every detour call a plan makes, and one search (10 miles) around each Hours-of-Service
stop of every route, two seconds apart. The files are OSM-derived data (ODbL).
"""

from __future__ import annotations

from datetime import datetime
from pathlib import Path
from typing import Any

from django.conf import settings
from django.core.management.base import BaseCommand

from planner.clients.base import Deadline, FrozenClock
from planner.clients.factory import Clients, parse_fixed_now
from planner.clients.fixtures import (
    FixtureGeocodeTransport,
    FixtureOsrmTransport,
    RecordingGeocodeTransport,
    RecordingOsrmTransport,
    RecordingOverpassTransport,
)
from planner.clients.nominatim import CachedGeocoder, HttpGeocodeTransport
from planner.clients.osrm import HttpOsrmTransport, OsrmRouter
from planner.clients.overpass import CachedStopsProvider, HttpOverpassTransport
from planner.clients.synthetic_weather import SyntheticWeatherProvider
from planner.services.plan import build_plan
from planner.validation import LocationInput, TripRequest

STOPS_RADIUS_MI = 10  # the radius the app asks for by default
EXAMPLE_TRIPS = (
    ("Denver, CO", "Salt Lake City, UT", "America/Denver"),
    ("Chicago, IL", "Minneapolis, MN", "America/Chicago"),
)


def record(
    root: Path,
    now: datetime,
    user_agent: str,
    geocode_session: Any = None,
    osrm_session: Any = None,
    clock: Any = None,
    overpass_session: Any = None,
    only_stops: bool = False,
) -> list[str]:
    """Record both example trips under `root`; returns one line per trip for the console.

    With `only_stops` the geocodes and routes already on disk are replayed and only the Overpass searches
    are recorded (the trips, and so the plan, stay exactly as they were).
    """
    clock = clock or FrozenClock(now)
    countries = settings.WTR_GEOCODE_COUNTRIES
    if only_stops:
        geocoder = CachedGeocoder(FixtureGeocodeTransport(root), "fixture", countries)
        router = OsrmRouter(FixtureOsrmTransport(root), "fixture")
    else:
        geocoder = CachedGeocoder(
            RecordingGeocodeTransport(HttpGeocodeTransport(user_agent, clock, geocode_session), root),
            "record",
            countries,
        )
        router = OsrmRouter(
            RecordingOsrmTransport(HttpOsrmTransport(user_agent, clock, osrm_session), root), "record"
        )
    clients = Clients(
        mode="fixture",
        clock=clock,
        geocoder=geocoder,
        router=router,
        weather=SyntheticWeatherProvider(now),
        stops=CachedStopsProvider(
            RecordingOverpassTransport(
                HttpOverpassTransport(user_agent, clock, tuple(settings.WTR_OVERPASS_URLS), overpass_session),
                root,
            ),
            "record",
        ),
    )
    lines = []

    def deadline() -> Deadline:
        return Deadline(clock, settings.WTR_REQUEST_DEADLINE_S)

    searched: set[tuple[float, float]] = set()
    for origin, destination, tz in EXAMPLE_TRIPS:
        departure = now.replace(minute=0, second=0, microsecond=0)
        trip = TripRequest(
            origin=LocationInput(origin),
            destination=LocationInput(destination),
            departure_local=departure.strftime("%Y-%m-%dT%H:%M"),
            tz=tz,
            departure_utc=departure,
            weight_lb=35000,
            interval_mi=25,
            scenario="live",
            endpoint="plan",
        )
        plan = build_plan(trip, clients, deadline())
        routes = ", ".join(f"{r['id']} {r['distance_mi']} mi" for r in plan["routes"])
        places = 0
        for route in plan["routes"]:
            for stop in route["stops"]:
                cell = (round(stop["lat"], 3), round(stop["lon"], 3))
                if cell in searched:
                    continue
                searched.add(cell)
                clock.sleep(2.0)  # be polite to the public Overpass servers
                found = clients.stops.around(stop["lat"], stop["lon"], STOPS_RADIUS_MI, deadline())
                places += len(found)
        lines.append(
            f"{origin} -> {destination}: {routes}; stop searches: {len(searched)}, places seen: {places}"
        )
    return lines


class Command(BaseCommand):
    help = (
        "Record the example trips (geocoding, routing and the Overpass searches around their stops) "
        "into backend/fixtures from the live services."
    )

    def add_arguments(self, parser) -> None:
        parser.add_argument("--out", default=str(settings.WTR_FIXTURES_DIR), help="Output directory.")
        parser.add_argument(
            "--only-stops",
            action="store_true",
            help="Keep the recorded geocodes and routes; record only the Overpass searches.",
        )

    def handle(self, *args: Any, **options: Any) -> None:
        now = parse_fixed_now(settings.WTR_FIXED_NOW or "2026-12-10T15:00:00Z")
        for line in record(
            Path(options["out"]), now, settings.WTR_USER_AGENT, only_stops=options["only_stops"]
        ):
            self.stdout.write(line)
        self.stdout.write(self.style.SUCCESS("Fixtures recorded."))
