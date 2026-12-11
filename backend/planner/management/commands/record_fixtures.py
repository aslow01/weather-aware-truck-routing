"""Record geocodes, OSRM answers, elevations, Overpass searches and NWS alerts of the two example trips.

Run once: `uv run python manage.py record_fixtures`. Weather is synthetic, so only Nominatim, OSRM,
Open-Meteo's elevation endpoint (100 points a call, 11 seconds apart: the free tier counts each point),
Overpass and the National Weather Service are called: every detour call a plan makes, the named passes
near the high points, one search (10 miles) around each Hours-of-Service stop of every route (two seconds
apart), and the active alerts of the states the routes cross with the border of every zone they name. The
OSM files are ODbL data, the elevations are CC BY 4.0 data from Open-Meteo and the NWS files are public
domain. Fixture mode replays the alerts as if they had been recorded at its frozen "now".
"""

from __future__ import annotations

from datetime import datetime
from pathlib import Path
from typing import Any

from django.conf import settings
from django.core.management.base import BaseCommand
from django.test import override_settings

from planner.clients.base import Deadline, FrozenClock
from planner.clients.factory import Clients, parse_fixed_now
from planner.clients.fixtures import (
    FixtureElevationTransport,
    FixtureGeocodeTransport,
    FixtureNwsTransport,
    FixtureOsrmTransport,
    FixtureOverpassTransport,
    RecordingElevationTransport,
    RecordingGeocodeTransport,
    RecordingNwsTransport,
    RecordingOsrmTransport,
    RecordingOverpassTransport,
)
from planner.clients.nominatim import CachedGeocoder, HttpGeocodeTransport
from planner.clients.nws import HttpNwsTransport, NwsProvider
from planner.clients.open_meteo import HttpElevationTransport, OpenMeteoElevation
from planner.clients.osrm import HttpOsrmTransport, OsrmRouter
from planner.clients.overpass import CachedPassNames, CachedStopsProvider, HttpOverpassTransport
from planner.clients.synthetic_weather import SyntheticWeatherProvider
from planner.domain.geometry import decode_polyline
from planner.domain.nws import zones_needed
from planner.domain.state_boxes import states_crossed
from planner.errors import ApiError
from planner.services.plan import build_plan
from planner.validation import LocationInput, TripRequest

RECORD_DEADLINE_S = 900.0  # the elevation calls are paced to the free tier, so a trip takes minutes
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
    elevation_session: Any = None,
    only_stops: bool = False,
    only_terrain: bool = False,
    nws_session: Any = None,
    only_nws: bool = False,
) -> list[str]:
    """Record both example trips under `root`; returns one line per trip for the console.

    With `only_stops` the geocodes and routes already on disk are replayed and only the Overpass searches
    and the elevations are recorded (the trips, and so the plan, stay exactly as they were). With
    `only_terrain` the stop searches are replayed as well and only the elevations and the named passes
    are recorded; `only_nws` replays all of that and records only the National Weather Service alerts and
    zone borders.
    """
    clock = clock or FrozenClock(now)
    countries = settings.WTR_GEOCODE_COUNTRIES
    replay_stops = only_terrain or only_nws
    record_nws = not (only_stops or only_terrain)
    if only_stops or only_terrain or only_nws:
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
    overpass = RecordingOverpassTransport(
        HttpOverpassTransport(
            user_agent, clock, tuple(settings.WTR_OVERPASS_URLS), overpass_session, timeouts=(10.0, 60.0)
        ),
        root,
    )
    clients = Clients(
        mode="fixture",
        clock=clock,
        geocoder=geocoder,
        router=router,
        weather=SyntheticWeatherProvider(now),
        stops=CachedStopsProvider(
            FixtureOverpassTransport(root) if replay_stops else overpass,
            "fixture" if replay_stops else "record",
        ),
        elevation=OpenMeteoElevation(
            FixtureElevationTransport(root)
            if only_nws
            else RecordingElevationTransport(
                HttpElevationTransport(
                    user_agent,
                    clock,
                    elevation_session,
                    base_url=settings.WTR_OPEN_METEO_URL,
                    min_interval_s=11.0,  # 100 points a call, 600 points a minute allowed
                ),
                root,
            ),
            "fixture" if only_nws else "record",
        ),
        passes=CachedPassNames(FixtureOverpassTransport(root) if only_nws else overpass, "record"),
        nws=NwsProvider(
            RecordingNwsTransport(
                HttpNwsTransport(settings.WTR_NWS_USER_AGENT, clock, settings.WTR_NWS_URL, nws_session), root
            )
            if record_nws
            else FixtureNwsTransport(root, now),
            "record",
            clock,
        ),
    )
    lines = []

    def deadline() -> Deadline:
        return Deadline(clock, RECORD_DEADLINE_S)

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
        with override_settings(WTR_ELEVATION_BUDGET_S=RECORD_DEADLINE_S):
            plan = build_plan(trip, clients, deadline())
        if any(route["elevation_profile"] is None for route in plan["routes"]):
            raise RuntimeError("The elevation service did not answer; run the recording again.")
        crests = sorted(
            {
                (round(high["lat"], 3) + 0.0, round(high["lon"], 3) + 0.0)
                for route in plan["routes"]
                for high in route["high_points"]
            }
        )
        unnamed = ""
        if crests:  # the plan gives the search a short budget; here it may take as long as it needs
            try:
                clients.passes.names(crests, deadline())
            except ApiError as error:  # keep going: the elevations of the next trip are worth recording
                unnamed = f" (the pass search failed: {error.code}; run again to record it)"
        routes = ", ".join(f"{r['id']} {r['distance_mi']} mi" for r in plan["routes"])
        places = 0
        if record_nws:
            _record_alerts(clients.nws, plan, deadline())
        for route in [] if replay_stops else plan["routes"]:
            for stop in route["stops"]:
                cell = (round(stop["lat"], 3), round(stop["lon"], 3))
                if cell in searched:
                    continue
                searched.add(cell)
                clock.sleep(2.0)  # be polite to the public Overpass servers
                found = clients.stops.around(stop["lat"], stop["lon"], STOPS_RADIUS_MI, deadline())
                places += len(found)
        found = {} if unnamed or not crests else clients.passes.names(crests, deadline())
        passes = [f"{found.get(point, '(no name)')}" for point in crests]
        lines.append(
            f"{origin} -> {destination}: {routes}; stop searches: {len(searched)}, places seen: {places}; "
            f"high points: {', '.join(dict.fromkeys(passes)) or 'none'}{unnamed}"
        )
    return lines


def _record_alerts(nws: NwsProvider, plan: dict[str, Any], deadline: Deadline) -> None:
    """Record every alert of the crossed states and the border of every zone they name.

    The plan itself fetched only the zones of alerts in force during the trip *as of the recording moment*;
    fixture mode replays the alerts shifted in time, so a different set of them can matter. Recording all
    the zones makes the replay complete whatever the shift.
    """
    points = [p for route in plan["routes"] for p in decode_polyline(route["geometry"])[::25]]
    areas = states_crossed(points)
    alerts, _ = nws.active_alerts(areas, deadline)
    nws.zones(zones_needed(alerts), deadline)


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
            help="Keep the recorded geocodes and routes; record only the Overpass searches and elevations.",
        )
        parser.add_argument(
            "--only-terrain",
            action="store_true",
            help="Keep everything recorded; record only the elevations and the named passes.",
        )
        parser.add_argument(
            "--only-nws",
            action="store_true",
            help="Keep everything recorded; record only the National Weather Service alerts and zones.",
        )

    def handle(self, *args: Any, **options: Any) -> None:
        now = parse_fixed_now(settings.WTR_FIXED_NOW or "2026-12-10T15:00:00Z")
        for line in record(
            Path(options["out"]),
            now,
            settings.WTR_USER_AGENT,
            only_stops=options["only_stops"],
            only_terrain=options["only_terrain"],
            only_nws=options["only_nws"],
        ):
            self.stdout.write(line)
        self.stdout.write(self.style.SUCCESS("Fixtures recorded."))
