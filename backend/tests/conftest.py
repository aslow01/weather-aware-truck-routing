"""Test setup: no network, a fresh in-memory cache per test, fake clients on demand."""

from __future__ import annotations

import socket
import uuid
from dataclasses import dataclass
from typing import Any

import pytest

from planner.clients.nominatim import CachedGeocoder

from .fakes import (
    FakeClock,
    FakeGeocodeTransport,
    FakeRouter,
    FakeWeather,
    calm_series,
    line,
    osrm_body,
    timed_route,
)


@pytest.fixture(autouse=True)
def block_network(monkeypatch):
    def refuse(*args, **kwargs):
        raise RuntimeError("Network access is blocked in tests.")

    monkeypatch.setattr(socket.socket, "connect", refuse)


@pytest.fixture(autouse=True)
def fresh_cache(settings):
    settings.CACHES = {
        "default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache", "LOCATION": uuid.uuid4().hex}
    }


DENVER = (39.7392, -104.9903)
SLC = (40.7608, -111.8910)
CHICAGO = (41.8781, -87.6298)
MINNEAPOLIS = (44.9778, -93.2650)
PLACES = {
    "denver, co": DENVER,
    "salt lake city, ut": SLC,
    "chicago, il": CHICAGO,
    "minneapolis, mn": MINNEAPOLIS,
}


@dataclass
class World:
    """Fake upstreams behind the real views: the pieces a test inspects or replaces."""

    clock: FakeClock
    geocoder: CachedGeocoder
    geocoding: FakeGeocodeTransport
    router: FakeRouter
    weather: FakeWeather
    mode: str = "live"
    elevation: Any = None  # a FakeElevation, to give plans an elevation profile
    passes: Any = None  # a FakePassNames
    nws: Any = None  # a NwsProvider, or None: alerts are then "unavailable"


@pytest.fixture
def world(monkeypatch) -> World:
    from planner.clients.factory import Clients

    clock = FakeClock()
    base = line(DENVER, SLC)
    primary = osrm_body(timed_route(base, summary="I 70, I 80"))

    def routes(points, alternatives, n):
        if len(points) == 2:
            return primary
        path = line(points[0], points[1]) + line(points[1], points[2])[1:]
        return osrm_body(timed_route(path, summary="Detour"))

    now_ts = int(clock.now().timestamp())
    geocoding = FakeGeocodeTransport(dict(PLACES))
    holder = World(
        clock=clock,
        geocoder=CachedGeocoder(geocoding, "live", "us,ca"),
        geocoding=geocoding,
        router=FakeRouter(routes),
        weather=FakeWeather(lambda cell: calm_series(now_ts)),
    )

    def build(mode: str) -> Any:
        return Clients(
            holder.mode,
            clock,
            holder.geocoder,
            holder.router,
            holder.weather,
            elevation=holder.elevation,
            passes=holder.passes,
            nws=holder.nws,
        )

    monkeypatch.setattr("planner.views.factory.build_clients", build)
    return holder
