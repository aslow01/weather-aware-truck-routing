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
    coords: list[tuple[float, float]],
    *,
    speed_mps: float = 25.0,
    summary: str = "",
    steps: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """An OSRM route (coordinates are (lat, lon); the payload uses [lon, lat]) with consistent annotations."""
    from planner.domain.geometry import haversine_mi

    dist = [haversine_mi(*a, *b) * 1609.344 for a, b in zip(coords, coords[1:], strict=False)]
    dur = [d / speed_mps for d in dist]
    leg: dict[str, Any] = {"summary": summary, "annotation": {"distance": dist, "duration": dur}}
    if steps is not None:
        leg["steps"] = steps
    return {
        "geometry": {"type": "LineString", "coordinates": [[lon, lat] for lat, lon in coords]},
        "distance": sum(dist),
        "duration": sum(dur),
        "legs": [leg],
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
    steps: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """An OSRM route whose total duration is exactly `total_s` (spread in proportion to distance)."""
    route = osrm_route(coords, speed_mps=speed_mps, summary=summary, steps=steps)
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
    """A WeatherSeries from 24 h before `now_ts` (floored to the hour) for `hours` hours; columns override.

    The detail columns (`temp`, `apparent`, `code`, `visibility`, `pop`, `freezing`) and `fetched_ts` are
    passed through when given; a plain number is repeated for every hour.
    """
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
    detail = {}
    for name in ("temp", "apparent", "code", "visibility", "pop", "freezing"):
        if name in columns:
            value = columns.pop(name)
            detail[name] = (value,) * hours if isinstance(value, int | float) else tuple(value)
    fetched_ts = columns.pop("fetched_ts", 0)
    for name, value in columns.items():
        columns[name] = (value,) * hours if isinstance(value, int | float) else tuple(value)
    defaults.update(columns)
    return WeatherSeries(
        times,
        defaults["wind"],
        defaults["gust"],
        defaults["rain"],
        defaults["showers"],
        defaults["snow"],
        **detail,
        fetched_ts=fetched_ts,
    )


class FakeWeather:
    source = "open-meteo"

    def __init__(self, factory) -> None:
        self.factory = factory  # (cell or spot) -> WeatherSeries
        self.calls: list[set] = []
        self.spot_calls: list[set] = []
        self.run = None  # a WeatherRun, or None

    def series(self, cells, deadline):
        wanted = set(cells)
        self.calls.append(wanted)
        return {cell: self.factory(cell) for cell in wanted}

    def spot_series(self, spots, deadline):
        wanted = set(spots)
        self.spot_calls.append(wanted)
        return {spot: self.factory(spot) for spot in wanted}

    def run_info(self, deadline):
        return self.run


class FakeElevation:
    """Elevation provider double: `height(lat, lon)` in metres; records every call; can be told to fail."""

    def __init__(self, height, error: BaseException | None = None) -> None:
        self.height = height
        self.error = error
        self.calls: list[list[tuple[float, float]]] = []

    def elevations(self, points, deadline):
        self.calls.append(list(points))
        if self.error is not None:
            raise self.error
        return [float(self.height(lat, lon)) for lat, lon in points]


class FakePassNames:
    """Pass-name double: names every point it is asked about, or fails."""

    def __init__(self, name: str | None = "Test Pass", error: BaseException | None = None) -> None:
        self.name = name
        self.error = error
        self.hold: threading.Event | None = None  # when set up, `names` waits for it (a slow server)
        self.calls: list[list[tuple[float, float]]] = []

    def names(self, points, deadline):
        self.calls.append(list(points))
        if self.hold is not None:
            self.hold.wait(timeout=5)
        if self.error is not None:
            raise self.error
        return {} if self.name is None else {p: self.name for p in points}


class FakeNwsTransport:
    """NWS stand-in: a scripted alerts body and zone borders; counts the calls that reach it."""

    def __init__(
        self,
        body: dict[str, Any] | None = None,
        zones: dict[str, dict[str, Any] | None] | None = None,
        fail: BaseException | None = None,
        zone_fail: set[str] | None = None,
        stations: dict[str, Any] | None = None,
        observations: dict[str, Any] | None = None,
    ) -> None:
        self.stations_body = stations
        self.observations = observations or {}
        self.station_calls: list[tuple[float, float]] = []
        self.observation_calls: list[str] = []
        self.body = body if body is not None else {"features": []}
        self.zones = zones or {}
        self.fail = fail
        self.zone_fail = zone_fail or set()
        self.alert_calls: list[tuple[str, ...]] = []
        self.zone_calls: list[str] = []
        self._lock = threading.Lock()

    def alerts(self, areas, deadline):
        self.alert_calls.append(tuple(areas))
        if self.fail is not None:
            raise self.fail
        return self.body

    def stations(self, lat, lon, deadline):
        with self._lock:
            self.station_calls.append((lat, lon))
        if self.fail is not None:
            raise self.fail
        return self.stations_body

    def observation(self, station, deadline):
        with self._lock:
            self.observation_calls.append(station)
        return self.observations.get(station)

    def zone(self, zone_id, deadline):
        with self._lock:
            self.zone_calls.append(zone_id)
        if zone_id in self.zone_fail:
            raise requests.ConnectionError("down")
        geometry = self.zones.get(zone_id)
        return {"geometry": geometry} if geometry else None
