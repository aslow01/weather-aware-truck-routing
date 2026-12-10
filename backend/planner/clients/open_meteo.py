"""Open-Meteo adapter: cell de-duplication, chunks of at most 100, up to 3 in parallel."""

from __future__ import annotations

import logging
import math
from collections.abc import Iterable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from ..errors import UpstreamError
from . import cache as wtr_cache
from .base import Cell, Clock, Deadline, HttpHelper, RetryPolicy, WeatherSeries

logger = logging.getLogger(__name__)

SERVICE = "weather"
BASE_URL = "https://api.open-meteo.com"
CHUNK_SIZE = 100
MAX_PARALLEL = 3
VARIABLES = ("wind_speed_10m", "wind_gusts_10m", "rain", "showers", "snowfall")
EXPECTED_UNITS = {
    "wind_speed_10m": "km/h",
    "wind_gusts_10m": "km/h",
    "rain": "mm",
    "showers": "mm",
    "snowfall": "cm",
}


def cell_of(lat: float, lon: float) -> Cell:
    """The 0.05 degree weather cell of a point: `floor(x * 20 + 0.5)` on each axis."""
    return math.floor(lat * 20 + 0.5), math.floor(lon * 20 + 0.5)


def cell_center(cell: Cell) -> tuple[float, float]:
    return cell[0] / 20, cell[1] / 20


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value)


def parse_series(entry: Any) -> WeatherSeries:
    """One Open-Meteo location object -> WeatherSeries. Malformed payloads are upstream errors."""
    try:
        units = entry["hourly_units"]
        if any(units.get(name) != unit for name, unit in EXPECTED_UNITS.items()):
            raise UpstreamError(SERVICE)
        hourly = entry["hourly"]
        times = tuple(int(t) for t in hourly["time"])
        columns = []
        for name in VARIABLES:
            values = hourly[name]
            if len(values) != len(times):
                raise UpstreamError(SERVICE)
            columns.append(tuple(_number(v) for v in values))
    except (KeyError, TypeError, ValueError, AttributeError):
        raise UpstreamError(SERVICE) from None
    if not times:
        raise UpstreamError(SERVICE)
    return WeatherSeries(times, *columns)


class OpenMeteoProvider:
    source = "open-meteo"

    def __init__(
        self,
        mode: str,
        user_agent: str,
        clock: Clock,
        session: Any | None = None,
        base_url: str = BASE_URL,
    ) -> None:
        self._mode = mode
        self._http = HttpHelper(
            service=SERVICE,
            base_url=base_url,
            user_agent=user_agent,
            timeouts=(3.0, 15.0),
            policy=RetryPolicy(retries=2, backoff_s=(0.5, 1.5), retry_after_cap_s=3.0),
            clock=clock,
            session=session,
        )

    def series(self, cells: Iterable[Cell], deadline: Deadline) -> dict[Cell, WeatherSeries]:
        wanted = sorted(set(cells))
        result: dict[Cell, WeatherSeries] = {}
        missing: list[Cell] = []
        for cell in wanted:
            cached = wtr_cache.cache_get(wtr_cache.weather_key(self._mode, cell))
            if isinstance(cached, WeatherSeries):
                result[cell] = cached
            else:
                missing.append(cell)
        chunks = [missing[i : i + CHUNK_SIZE] for i in range(0, len(missing), CHUNK_SIZE)]
        if chunks:
            # All-or-nothing: every chunk runs (good ones stay cached), then the first failure wins.
            with ThreadPoolExecutor(max_workers=min(MAX_PARALLEL, len(chunks))) as pool:
                futures = [pool.submit(self._fetch_chunk, chunk, deadline) for chunk in chunks]
                outcomes = [f.exception() or f.result() for f in futures]
            for outcome in outcomes:
                if isinstance(outcome, BaseException):
                    raise outcome
                result.update(outcome)
        return result

    def _fetch_chunk(self, chunk: list[Cell], deadline: Deadline) -> dict[Cell, WeatherSeries]:
        centers = [cell_center(c) for c in chunk]
        params = {
            "latitude": ",".join(f"{lat:.2f}" for lat, _ in centers),
            "longitude": ",".join(f"{lon:.2f}" for _, lon in centers),
            "hourly": ",".join(VARIABLES),
            "timezone": "GMT",
            "timeformat": "unixtime",
            "past_days": "1",
            "forecast_days": "12",
        }
        _, body = self._http.get_json("/v1/forecast", params, deadline)
        entries = [body] if isinstance(body, dict) else body
        if not isinstance(entries, list) or len(entries) != len(chunk):
            raise UpstreamError(SERVICE)  # fewer (or more) series than cells
        parsed = {}
        for cell, entry in zip(chunk, entries, strict=True):
            series = parse_series(entry)
            wtr_cache.cache_set(wtr_cache.weather_key(self._mode, cell), series, wtr_cache.TTL_WEATHER_S)
            parsed[cell] = series
        return parsed
