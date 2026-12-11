"""Builds the client set from the mode and the scenario (reads configuration, with settings.py)."""

from __future__ import annotations

import threading
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any

from django.conf import settings

from .base import (
    Clock,
    ElevationProvider,
    FrozenClock,
    Geocoder,
    PassNameProvider,
    Router,
    StopsProvider,
    SystemClock,
    WeatherProvider,
)
from .demo_alerts import DemoNwsTransport
from .fixtures import (
    FixtureElevationTransport,
    FixtureGeocodeTransport,
    FixtureNwsTransport,
    FixtureOsrmTransport,
    FixtureOverpassTransport,
    load_seeds,
)
from .nominatim import CachedGeocoder, HttpGeocodeTransport
from .nws import HttpNwsTransport, NwsProvider
from .open_meteo import HttpElevationTransport, OpenMeteoElevation, OpenMeteoProvider
from .ors import HgvRouter, OrsRouter
from .osrm import HttpOsrmTransport, OsrmRouter
from .overpass import CachedPassNames, CachedStopsProvider, HttpOverpassTransport
from .synthetic_weather import SyntheticWeatherProvider


@dataclass(frozen=True)
class Clients:
    mode: str  # "live" or "fixture"
    clock: Clock
    geocoder: Geocoder
    router: Router
    weather: WeatherProvider
    stops: StopsProvider | None = None  # tests that do not look for stops leave it out
    elevation: ElevationProvider | None = None  # without it a plan has no elevation profile or high points
    passes: PassNameProvider | None = None  # without it high points are not named
    nws: NwsProvider | None = None  # None: no alerts (a plan then says they are unavailable)


_lock = threading.Lock()
_live: dict[str, Any] = {}


def parse_fixed_now(text: str) -> datetime:
    return datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone(UTC)


def _live_parts() -> dict[str, Any]:
    """Process-wide live adapters: one throttle and one session per upstream, shared by every request."""
    with _lock:
        if not _live:
            clock = SystemClock()
            agent = settings.WTR_USER_AGENT
            countries = settings.WTR_GEOCODE_COUNTRIES
            _live["clock"] = clock
            _live["geocoder"] = CachedGeocoder(
                HttpGeocodeTransport(agent, clock), "live", countries, load_seeds(settings.WTR_FIXTURES_DIR)
            )
            osrm = OsrmRouter(
                HttpOsrmTransport(
                    agent,
                    clock,
                    base_url=settings.WTR_OSRM_URL,
                    min_interval_s=settings.WTR_OSRM_MIN_INTERVAL_S,
                ),
                "live",
            )
            if settings.WTR_ORS_API_KEY:
                ors = OrsRouter(agent, settings.WTR_ORS_API_KEY, clock, settings.WTR_ORS_URL)
                _live["router"] = HgvRouter(ors, osrm, clock)
            else:
                _live["router"] = osrm
            _live["weather"] = OpenMeteoProvider("live", agent, clock, base_url=settings.WTR_OPEN_METEO_URL)
            overpass = HttpOverpassTransport(agent, clock, tuple(settings.WTR_OVERPASS_URLS))
            _live["stops"] = CachedStopsProvider(overpass, "live")
            _live["passes"] = CachedPassNames(overpass, "live")
            _live["elevation"] = OpenMeteoElevation(
                HttpElevationTransport(agent, clock, base_url=settings.WTR_OPEN_METEO_URL), "live"
            )
            _live["nws"] = NwsProvider(
                HttpNwsTransport(settings.WTR_NWS_USER_AGENT, clock, settings.WTR_NWS_URL), "live", clock
            )
        return _live


def build_clients(mode: str) -> Clients:
    if mode == "fixture":
        root = settings.WTR_FIXTURES_DIR
        now = parse_fixed_now(settings.WTR_FIXED_NOW)
        return Clients(
            mode="fixture",
            clock=FrozenClock(now),
            geocoder=CachedGeocoder(FixtureGeocodeTransport(root), "fixture", settings.WTR_GEOCODE_COUNTRIES),
            router=OsrmRouter(FixtureOsrmTransport(root), "fixture"),
            weather=SyntheticWeatherProvider(now),
            stops=CachedStopsProvider(FixtureOverpassTransport(root), "fixture"),
            elevation=OpenMeteoElevation(FixtureElevationTransport(root), "fixture"),
            passes=CachedPassNames(FixtureOverpassTransport(root), "fixture"),
            nws=NwsProvider(FixtureNwsTransport(root, now), "fixture", FrozenClock(now)),
        )
    parts = _live_parts()
    return Clients(
        "live",
        parts["clock"],
        parts["geocoder"],
        parts["router"],
        parts["weather"],
        parts["stops"],
        parts["elevation"],
        parts["passes"],
        parts["nws"],
    )


def for_scenario(clients: Clients, scenario: str) -> Clients:
    """`demo` swaps live weather for synthetic storms anchored at the current hour."""
    if scenario != "demo" or clients.mode == "fixture":
        return clients
    anchor = clients.clock.now().replace(minute=0, second=0, microsecond=0)
    return replace(
        clients,
        weather=SyntheticWeatherProvider(anchor),
        nws=NwsProvider(DemoNwsTransport(anchor), "demo", clients.clock),
    )
