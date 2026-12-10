"""Test doubles: a controllable clock, a scripted HTTP session and payload builders. No network."""

from __future__ import annotations

import json
import threading
from datetime import UTC, datetime
from typing import Any

import requests

from planner.clients.base import Deadline


class FakeClock:
    """`sleep` advances time instantly and records the waits."""

    def __init__(self, now: datetime | None = None) -> None:
        self._now = now or datetime(2026, 12, 10, 15, 0, tzinfo=UTC)
        self._mono = 1000.0
        self.sleeps: list[float] = []
        self._lock = threading.Lock()

    def now(self) -> datetime:
        return self._now

    def monotonic(self) -> float:
        return self._mono

    def sleep(self, seconds: float) -> None:
        with self._lock:
            self.sleeps.append(seconds)
            self._mono += seconds

    def advance(self, seconds: float) -> None:
        self._mono += seconds


def deadline(clock: FakeClock | None = None, seconds: float = 50.0) -> Deadline:
    return Deadline(clock or FakeClock(), seconds)


class FakeResponse:
    def __init__(self, status: int = 200, body: Any = None, headers: dict[str, str] | None = None) -> None:
        self.status_code = status
        self._body = body
        self.headers = headers or {}

    def json(self) -> Any:
        if isinstance(self._body, str):
            return json.loads(self._body)
        return self._body


class FakeSession:
    """Plays scripted outcomes in order (a response, or an exception to raise); records every call."""

    def __init__(self, *script: Any, handler: Any = None) -> None:
        self.script = list(script)
        self.handler = handler
        self.calls: list[dict[str, Any]] = []
        self._lock = threading.Lock()

    def get(self, url: str, params: dict[str, str] | None = None, **kwargs: Any) -> FakeResponse:
        with self._lock:
            self.calls.append({"url": url, "params": dict(params or {}), **kwargs})
            if self.handler is not None:
                outcome = self.handler(url, params or {})
            else:
                outcome = self.script.pop(0) if len(self.script) > 1 else self.script[0]
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome


TIMEOUT = requests.ReadTimeout("slow")


def unit_table() -> dict[str, str]:
    return {
        "time": "unixtime",
        "wind_speed_10m": "km/h",
        "wind_gusts_10m": "km/h",
        "rain": "mm",
        "showers": "mm",
        "snowfall": "cm",
    }


def openmeteo_entry(
    start: int = 1_765_324_800, hours: int = 24, wind: float = 10.0, **overrides: Any
) -> dict[str, Any]:
    hourly = {
        "time": [start + 3600 * i for i in range(hours)],
        "wind_speed_10m": [wind] * hours,
        "wind_gusts_10m": [wind * 1.5] * hours,
        "rain": [0.0] * hours,
        "showers": [0.0] * hours,
        "snowfall": [0.0] * hours,
    }
    hourly.update(overrides)
    return {"hourly_units": unit_table(), "hourly": hourly}


def osrm_route(
    coords: list[tuple[float, float]], *, speed_mps: float = 25.0, summary: str = ""
) -> dict[str, Any]:
    """An OSRM route (coordinates are (lat, lon); the payload uses [lon, lat]) with consistent annotations."""
    from planner.domain.geometry import haversine_mi

    dist = [haversine_mi(*a, *b) * 1609.344 for a, b in zip(coords, coords[1:], strict=False)]
    dur = [d / speed_mps for d in dist]
    return {
        "geometry": {"type": "LineString", "coordinates": [[lon, lat] for lat, lon in coords]},
        "distance": sum(dist),
        "duration": sum(dur),
        "legs": [{"summary": summary, "annotation": {"distance": dist, "duration": dur}}],
    }


def osrm_body(*routes: dict[str, Any], snap: tuple[float, float] = (5.0, 5.0)) -> dict[str, Any]:
    return {
        "code": "Ok",
        "routes": list(routes),
        "waypoints": [{"distance": snap[0]}, {"distance": snap[1]}],
    }


# --- Geometry and router doubles -------------------------------------------------------------------


def line(a: tuple[float, float], b: tuple[float, float], step_mi: float = 2.0) -> list[tuple[float, float]]:
    """Points from a to b spaced about `step_mi` miles apart (linear in lat/lon)."""
    from planner.domain.geometry import haversine_mi

    n = max(int(haversine_mi(*a, *b) / step_mi), 1)
    return [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(n + 1)]


def timed_route(
    coords: list[tuple[float, float]],
    total_s: float | None = None,
    *,
    summary: str = "",
    speed_mps: float = 20.0,
) -> dict[str, Any]:
    """An OSRM route whose total duration is exactly `total_s` (spread in proportion to distance)."""
    route = osrm_route(coords, speed_mps=speed_mps, summary=summary)
    if total_s is not None:
        durations = route["legs"][0]["annotation"]["duration"]
        factor = total_s / sum(durations)
        route["legs"][0]["annotation"]["duration"] = [d * factor for d in durations]
        route["duration"] = total_s
    return route


class FakeRouter:
    """Scripted OSRM answers: `handler(points, alternatives, call_index)`; records every call."""

    def __init__(self, handler: Any) -> None:
        self.handler = handler
        self.calls: list[tuple[list[tuple[float, float]], bool]] = []

    def route(self, points, alternatives, deadline):
        from planner.clients.osrm import parse_response

        self.calls.append((list(points), alternatives))
        outcome = self.handler(list(points), alternatives, len(self.calls) - 1)
        if isinstance(outcome, BaseException):
            raise outcome
        return parse_response(outcome)


class FakeGeocodeTransport:
    """Nominatim stand-in: resolves casefolded text from a dict; counts the calls that reach it."""

    def __init__(self, places: dict[str, tuple[float, float]]) -> None:
        self.places = places
        self.calls: list[str] = []

    def search(self, key, text, countries, deadline):
        self.calls.append(text)
        found = self.places.get(" ".join(text.casefold().split()))
        if found is None:
            return None
        return {"lat": str(found[0]), "lon": str(found[1]), "display_name": f"{text} (label)"}


def calm_series(now_ts: int, wind_kmh: float = 10.0, hours: int = 24 * 14, **columns: Any):
    """A WeatherSeries from 24 h before `now_ts` (floored to the hour) for `hours` hours; columns override."""
    from planner.domain.models import WeatherSeries

    first = now_ts - now_ts % 3600 - 24 * 3600
    times = tuple(first + 3600 * i for i in range(hours))
    zero = (0.0,) * hours
    defaults = {
        "wind": (wind_kmh,) * hours,
        "gust": (wind_kmh * 1.5,) * hours,
        "rain": zero,
        "showers": zero,
        "snow": zero,
    }
    defaults.update(columns)
    return WeatherSeries(
        times, defaults["wind"], defaults["gust"], defaults["rain"], defaults["showers"], defaults["snow"]
    )


class FakeWeather:
    source = "open-meteo"

    def __init__(self, factory) -> None:
        self.factory = factory  # (cell) -> WeatherSeries
        self.calls: list[set] = []

    def series(self, cells, deadline):
        wanted = set(cells)
        self.calls.append(wanted)
        return {cell: self.factory(cell) for cell in wanted}
