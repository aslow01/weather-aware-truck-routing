"""Open-Meteo adapter: forecast spots and cells, de-duplication, chunks of at most 100, up to 3 in parallel.

Three kinds of request share one host (the real one, or the relay in `infra/weather-proxy`):

* `/v1/forecast` for the heatmap, in 0.05 degree cells, with the five variables of the risk rules;
* `/v1/forecast` for the plan, in 0.01 degree spots at the road's own elevation, with those five plus
  temperature, feels-like, sky code, visibility, rain chance and freezing level (11 variables, so the free
  tier counts each spot as two calls);
* `/v1/elevation` for the road's elevation profile, and the model's run time (`meta.json`).
"""

from __future__ import annotations

import logging
import math
from collections.abc import Callable, Iterable, Sequence
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Protocol

from ..domain.timezones import valid_zone
from ..errors import UpstreamError
from . import cache as wtr_cache
from .base import (
    NO_ELEVATION,
    Cell,
    Clock,
    Deadline,
    HttpHelper,
    RetryPolicy,
    Spot,
    Throttle,
    WeatherRun,
    WeatherSeries,
)

logger = logging.getLogger(__name__)

SERVICE = "weather"
ELEVATION_SERVICE = "elevation"
BASE_URL = "https://api.open-meteo.com"
CHUNK_SIZE = 100
MIN_ELEVATION_M = -500.0  # below Death Valley and above Denali: anything else is a bad answer, not ground
MAX_ELEVATION_M = 9000.0
MAX_PARALLEL = 3
VARIABLES = ("wind_speed_10m", "wind_gusts_10m", "rain", "showers", "snowfall")
DETAIL_VARIABLES = (
    "temperature_2m",
    "apparent_temperature",
    "weather_code",
    "visibility",
    "precipitation_probability",
    "freezing_level_height",
)
EXPECTED_UNITS = {
    "wind_speed_10m": "km/h",
    "wind_gusts_10m": "km/h",
    "rain": "mm",
    "showers": "mm",
    "snowfall": "cm",
}
DETAIL_UNITS = {
    "temperature_2m": "°C",
    "apparent_temperature": "°C",
    "weather_code": "wmo code",
    "visibility": "m",
    "precipitation_probability": "%",
    "freezing_level_height": "m",
}
MODEL_META_PATH = "/data/ncep_hrrr_conus/static/meta.json"
ELEVATION_PATH = "/v1/elevation"


def cell_of(lat: float, lon: float) -> Cell:
    """The 0.05 degree weather cell of a point: `floor(x * 20 + 0.5)` on each axis."""
    return math.floor(lat * 20 + 0.5), math.floor(lon * 20 + 0.5)


def cell_center(cell: Cell) -> tuple[float, float]:
    return cell[0] / 20, cell[1] / 20


def spot_of(lat: float, lon: float, elev_m: float | None = None) -> Spot:
    """The 0.01 degree forecast spot of a point, with the road elevation rounded to 10 m."""
    elevation = NO_ELEVATION if elev_m is None else math.floor(elev_m / 10 + 0.5) * 10
    return Spot(math.floor(lat * 100 + 0.5), math.floor(lon * 100 + 0.5), elevation)


def spot_center(spot: Spot) -> tuple[float, float]:
    return spot.ilat / 100, spot.ilon / 100


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        return None  # json.loads also accepts NaN and Infinity; neither is a reading
    return float(value)


def parse_series(entry: Any, *, detail: bool = False, fetched_ts: int = 0) -> WeatherSeries:
    """One Open-Meteo location object -> WeatherSeries. Malformed payloads are upstream errors.

    The five core variables must be present with their units. The detail variables are extras: one that
    is missing, has another unit or the wrong length is left out (the series then has an empty column),
    because the plan can be made without it.
    """
    try:
        units = entry["hourly_units"]
        if any(units.get(name) != unit for name, unit in EXPECTED_UNITS.items()):
            raise UpstreamError(SERVICE)
        hourly = entry["hourly"]
        # `timezone=auto` stamps hours on the location's own clock; a zone with a half-hour offset
        # (Newfoundland) then has stamps at :30 UTC. They are moved to the hour before, at most 30 minutes
        # off, so the slot rule that looks stamps up at the top of the UTC hour still finds them.
        times = tuple(int(t) - int(t) % 3600 for t in hourly["time"])
        columns = []
        for name in VARIABLES:
            values = hourly[name]
            if len(values) != len(times):
                raise UpstreamError(SERVICE)
            columns.append(tuple(_number(v) for v in values))
        extras = []
        for name in DETAIL_VARIABLES if detail else ():
            values = hourly.get(name)
            if values is None or len(values) != len(times) or units.get(name) != DETAIL_UNITS[name]:
                logger.warning("weather detail %s unusable; left out", name)
                extras.append(())
            else:
                extras.append(tuple(_number(v) for v in values))
    except (KeyError, TypeError, ValueError, AttributeError):
        raise UpstreamError(SERVICE) from None
    if not times:
        raise UpstreamError(SERVICE)
    return WeatherSeries(
        times, *columns, *extras, fetched_ts=fetched_ts, tz=valid_zone(entry.get("timezone"))
    )


def _chunked(items: Sequence[Any]) -> list[list[Any]]:
    return [list(items[i : i + CHUNK_SIZE]) for i in range(0, len(items), CHUNK_SIZE)]


def _run_chunks(chunks: list[list[Any]], work: Callable[[list[Any]], Any]) -> list[Any]:
    """Every chunk runs, up to 3 in parallel (good ones stay cached), then the first failure wins."""
    with ThreadPoolExecutor(max_workers=min(MAX_PARALLEL, len(chunks))) as pool:
        futures = [pool.submit(work, chunk) for chunk in chunks]
        outcomes = [f.exception() or f.result() for f in futures]
    for outcome in outcomes:
        if isinstance(outcome, BaseException):
            raise outcome
    return outcomes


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
        self._clock = clock
        self._http = HttpHelper(
            service=SERVICE,
            base_url=base_url,
            user_agent=user_agent,
            timeouts=(3.0, 15.0),
            policy=RetryPolicy(retries=2, backoff_s=(0.5, 1.5), retry_after_cap_s=3.0),
            clock=clock,
            session=session,
        )
        # The run time is a nicety: one quick try, never a retry that could hold up a plan.
        self._meta_http = HttpHelper(
            service=SERVICE,
            base_url=base_url,
            user_agent=user_agent,
            timeouts=(2.0, 4.0),
            policy=RetryPolicy(retries=0),
            clock=clock,
            session=session,
        )

    # --- Cells (heatmap) --------------------------------------------------------------------------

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
        if missing:
            for found in _run_chunks(_chunked(missing), lambda chunk: self._fetch_cells(chunk, deadline)):
                result.update(found)
        return result

    def _fetch_cells(self, chunk: list[Cell], deadline: Deadline) -> dict[Cell, WeatherSeries]:
        centers = [cell_center(c) for c in chunk]
        entries = self._fetch_forecast(centers, VARIABLES, None, len(chunk), deadline)
        parsed = {}
        for cell, entry in zip(chunk, entries, strict=True):
            series = parse_series(entry)
            wtr_cache.cache_set(wtr_cache.weather_key(self._mode, cell), series, wtr_cache.TTL_WEATHER_S)
            parsed[cell] = series
        return parsed

    # --- Spots (plan) -----------------------------------------------------------------------------

    def spot_series(self, spots: Iterable[Spot], deadline: Deadline) -> dict[Spot, WeatherSeries]:
        wanted = sorted(set(spots))
        result: dict[Spot, WeatherSeries] = {}
        missing: list[Spot] = []
        for spot in wanted:
            cached = wtr_cache.cache_get(wtr_cache.spot_key(self._mode, spot))
            if isinstance(cached, WeatherSeries):
                result[spot] = cached
            else:
                missing.append(spot)
        if missing:
            for found in _run_chunks(_chunked(missing), lambda chunk: self._fetch_spots(chunk, deadline)):
                result.update(found)
        return result

    def _fetch_spots(self, chunk: list[Spot], deadline: Deadline) -> dict[Spot, WeatherSeries]:
        centers = [spot_center(s) for s in chunk]
        elevations = [s.elev_m for s in chunk]
        entries = self._fetch_forecast(
            centers, VARIABLES + DETAIL_VARIABLES, elevations, len(chunk), deadline
        )
        now_ts = int(self._clock.now().timestamp())
        parsed = {}
        for spot, entry in zip(chunk, entries, strict=True):
            series = parse_series(entry, detail=True, fetched_ts=now_ts)
            wtr_cache.cache_set(wtr_cache.spot_key(self._mode, spot), series, wtr_cache.TTL_WEATHER_S)
            parsed[spot] = series
        return parsed

    def _fetch_forecast(
        self,
        centers: list[tuple[float, float]],
        variables: tuple[str, ...],
        elevations: list[int] | None,
        count: int,
        deadline: Deadline,
    ) -> list[Any]:
        params = {
            "latitude": ",".join(f"{lat:.2f}" for lat, _ in centers),
            "longitude": ",".join(f"{lon:.2f}" for _, lon in centers),
            "hourly": ",".join(variables),
            "timezone": "auto",  # the location's own IANA zone comes back with every series
            "timeformat": "unixtime",
            "past_days": "1",
            "forecast_days": "12",
        }
        if elevations is not None and any(e != NO_ELEVATION for e in elevations):
            # "nan" switches the downscaling off for a spot whose elevation is not known.
            params["elevation"] = ",".join("nan" if e == NO_ELEVATION else str(e) for e in elevations)
        _, body = self._http.get_json("/v1/forecast", params, deadline)
        entries = [body] if isinstance(body, dict) else body
        if not isinstance(entries, list) or len(entries) != count:
            raise UpstreamError(SERVICE)  # fewer (or more) series than locations
        return entries

    # --- Model run --------------------------------------------------------------------------------

    def run_info(self, deadline: Deadline) -> WeatherRun | None:
        key = wtr_cache.run_key(self._mode)
        cached = wtr_cache.cache_get(key)
        if isinstance(cached, WeatherRun):
            return cached
        try:
            _, body = self._meta_http.get_json(MODEL_META_PATH, None, deadline)
            init = int(body["last_run_initialisation_time"])
            available = body.get("last_run_availability_time")
            end = body.get("data_end_time")
            run = WeatherRun(
                init,
                int(available) if isinstance(available, int | float) else None,
                int(end) if isinstance(end, int | float) and not isinstance(end, bool) else None,
            )
        except Exception:  # a missing run time only hides one line of the interface
            logger.warning("weather model run time unavailable")
            return None
        wtr_cache.cache_set(key, run, wtr_cache.TTL_RUN_S)
        return run


class ElevationTransport(Protocol):
    def fetch(self, params: dict[str, str], deadline: Deadline) -> Any:
        """The parsed JSON of `/v1/elevation` for these query parameters."""


class HttpElevationTransport:
    def __init__(
        self,
        user_agent: str,
        clock: Clock,
        session: Any | None = None,
        base_url: str = BASE_URL,
        min_interval_s: float = 0.0,
    ) -> None:
        self._http = HttpHelper(
            service=ELEVATION_SERVICE,
            base_url=base_url,
            user_agent=user_agent,
            timeouts=(3.0, 6.0),
            policy=RetryPolicy(retries=1, backoff_s=(0.5,), retry_after_cap_s=2.0),
            clock=clock,
            throttle=Throttle(min_interval_s, clock) if min_interval_s else None,
            session=session,
        )

    def fetch(self, params: dict[str, str], deadline: Deadline) -> Any:
        _, body = self._http.get_json(ELEVATION_PATH, params, deadline)
        return body


class OpenMeteoElevation:
    """Ground elevation of road points from Open-Meteo's 90 m elevation model.

    Points are rounded to 4 decimals (about 11 m) and de-duplicated, so the three routes of a trip, which
    share most of their first miles, ask for each place once. The unique points go out in chunks of 100,
    each cached for 30 days under a digest of its coordinates (the ground does not move).
    """

    def __init__(self, transport: ElevationTransport, mode: str) -> None:
        self._transport = transport
        self._mode = mode

    def elevations(self, points: Sequence[tuple[float, float]], deadline: Deadline) -> list[float]:
        rounded = [(round(lat, 4) + 0.0, round(lon, 4) + 0.0) for lat, lon in points]
        unique = list(dict.fromkeys(rounded))
        found: dict[tuple[float, float], float] = {}
        if unique:
            chunks = _chunked(unique)
            for chunk, values in zip(
                chunks, _run_chunks(chunks, lambda c: self._fetch(c, deadline)), strict=True
            ):
                found.update(zip(chunk, values, strict=True))
        return [found[p] for p in rounded]

    def _fetch(self, chunk: list[tuple[float, float]], deadline: Deadline) -> list[float]:
        params = {
            "latitude": ",".join(f"{lat:.4f}" for lat, _ in chunk),
            "longitude": ",".join(f"{lon:.4f}" for _, lon in chunk),
        }
        key = wtr_cache.elevation_key(self._mode, wtr_cache.request_digest(ELEVATION_PATH, params))
        cached = wtr_cache.cache_get(key)
        if isinstance(cached, list) and len(cached) == len(chunk):
            return cached
        body = self._transport.fetch(params, deadline)
        values = body.get("elevation") if isinstance(body, dict) else None
        if not isinstance(values, list) or len(values) != len(chunk):
            raise UpstreamError(ELEVATION_SERVICE)
        numbers = [_number(v) for v in values]
        if any(v is None or not MIN_ELEVATION_M <= v <= MAX_ELEVATION_M for v in numbers):
            raise UpstreamError(ELEVATION_SERVICE)
        result = [float(v) for v in numbers if v is not None]
        wtr_cache.cache_set(key, result, wtr_cache.TTL_ELEVATION_S)
        return result
