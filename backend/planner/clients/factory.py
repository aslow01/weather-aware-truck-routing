"""Builds the client set from the mode and the scenario (reads configuration, with settings.py)."""

from __future__ import annotations

import threading
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any

from django.conf import settings

from .base import Clock, FrozenClock, Geocoder, Router, SystemClock, WeatherProvider
from .fixtures import (
    FixtureGeocodeTransport,
    FixtureOsrmTransport,
    load_seeds,
)
from .nominatim import CachedGeocoder, HttpGeocodeTransport
from .open_meteo import OpenMeteoProvider
from .osrm import HttpOsrmTransport, OsrmRouter
from .synthetic_weather import SyntheticWeatherProvider


@dataclass(frozen=True)
class Clients:
    mode: str  # "live" or "fixture"
    clock: Clock
    geocoder: Geocoder
    router: Router
    weather: WeatherProvider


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
            _live["router"] = OsrmRouter(HttpOsrmTransport(agent, clock), "live")
            _live["weather"] = OpenMeteoProvider("live", agent, clock, base_url=settings.WTR_OPEN_METEO_URL)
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
        )
    parts = _live_parts()
    return Clients("live", parts["clock"], parts["geocoder"], parts["router"], parts["weather"])


def for_scenario(clients: Clients, scenario: str) -> Clients:
    """`demo` swaps live weather for synthetic storms anchored at the current hour."""
    if scenario != "demo" or clients.mode == "fixture":
        return clients
    anchor = clients.clock.now().replace(minute=0, second=0, microsecond=0)
    return replace(clients, weather=SyntheticWeatherProvider(anchor))
