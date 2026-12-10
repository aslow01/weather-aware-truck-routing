"""Record geocodes and OSRM answers of the two example trips from the live services.

Run once: `uv run python manage.py record_fixtures`. Weather is synthetic, so only Nominatim and OSRM are
called, including every detour call a plan makes. The files are OSM-derived data (ODbL).
"""

from __future__ import annotations

from datetime import datetime
from pathlib import Path
from typing import Any

from django.conf import settings
from django.core.management.base import BaseCommand

from planner.clients.base import Deadline, FrozenClock
from planner.clients.factory import Clients, parse_fixed_now
from planner.clients.fixtures import RecordingGeocodeTransport, RecordingOsrmTransport
from planner.clients.nominatim import CachedGeocoder, HttpGeocodeTransport
from planner.clients.osrm import HttpOsrmTransport, OsrmRouter
from planner.clients.synthetic_weather import SyntheticWeatherProvider
from planner.services.plan import build_plan
from planner.validation import LocationInput, TripRequest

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
) -> list[str]:
    """Record both example trips under `root`; returns one line per trip for the console."""
    clock = clock or FrozenClock(now)
    countries = settings.WTR_GEOCODE_COUNTRIES
    clients = Clients(
        mode="fixture",
        clock=clock,
        geocoder=CachedGeocoder(
            RecordingGeocodeTransport(HttpGeocodeTransport(user_agent, clock, geocode_session), root),
            "record",
            countries,
        ),
        router=OsrmRouter(
            RecordingOsrmTransport(HttpOsrmTransport(user_agent, clock, osrm_session), root), "record"
        ),
        weather=SyntheticWeatherProvider(now),
    )
    lines = []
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
        plan = build_plan(trip, clients, Deadline(clock, settings.WTR_REQUEST_DEADLINE_S))
        routes = ", ".join(f"{r['id']} {r['distance_mi']} mi" for r in plan["routes"])
        lines.append(f"{origin} -> {destination}: {routes}")
    return lines


class Command(BaseCommand):
    help = "Record the example trips (geocoding and routing) into backend/fixtures from the live services."

    def add_arguments(self, parser) -> None:
        parser.add_argument("--out", default=str(settings.WTR_FIXTURES_DIR), help="Output directory.")

    def handle(self, *args: Any, **options: Any) -> None:
        now = parse_fixed_now(settings.WTR_FIXED_NOW or "2026-12-10T15:00:00Z")
        for line in record(Path(options["out"]), now, settings.WTR_USER_AGENT):
            self.stdout.write(line)
        self.stdout.write(self.style.SUCCESS("Fixtures recorded."))
