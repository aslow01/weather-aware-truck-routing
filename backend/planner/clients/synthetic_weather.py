"""Synthetic storms for fixture mode and the demo scenario.

Returns the same raw metric series as the Open-Meteo client, so unit conversion and slot logic run unchanged.
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime

from ..domain.geometry import haversine_mi
from .base import NO_ELEVATION, Cell, Deadline, Spot, WeatherRun, WeatherSeries
from .open_meteo import cell_center, spot_center

BASE_WIND_KMH = 13.0
BASE_GUST_KMH = 20.0
GUST_FACTOR = 1.4
HOURS_BEFORE = 24
HOURS_AFTER = 12 * 24


@dataclass(frozen=True)
class Storm:
    """One storm: a Gaussian in space (sigma, miles) and in time (peak hour, width), scaled by `amplitude`."""

    lat: float
    lon: float
    sigma_mi: float
    amplitude: float
    peak_h: float
    width_h: float

    def space(self, distance_mi: float) -> float:
        return math.exp(-(distance_mi**2) / (2 * self.sigma_mi**2))

    def time(self, t_hours: float) -> float:
        return math.exp(-(((t_hours - self.peak_h) / self.width_h) ** 2))

    def intensity(self, t_hours: float, distance_mi: float) -> float:
        return self.amplitude * self.time(t_hours) * self.space(distance_mi)


# Tuning constants. Design 2.14 starts from wind 110 km/h at hour 10 (sigma 8 h), snow 6.6 cm/h with
# sigma 40 mi and rain 15.2 mm/h. After the first recording they were tuned (never the risk rules) so that,
# for the example trip leaving at the next full hour (09:00 Denver, hour 1) on the recorded routes: every
# level appears in the 35,000 lb plan; 30,000 vs 30,001 lb turns the 100 mi wind stretch of Route A from
# Severe to No Travel; and the recommendation changes between 25,000 lb (Route A) and 35,000 lb (Route B).
# Snow stays under 7.62 cm/h (3.0 in/hr) so precipitation never reaches No Travel by itself.
WYOMING_WIND = Storm(41.60, -106.20, 70.0, 80.0, 6.0, 4.0)  # km/h added; I-80 near Arlington
COLORADO_SNOW = Storm(39.65, -106.05, 80.0, 7.0, 3.0, 4.0)  # cm/h; I-70 mountains and the Front Range
UTAH_RAIN = Storm(39.60, -110.80, 50.0, 15.2, 8.0, 8.0)  # mm/h


DEFAULT_ELEVATION_M = 1200.0  # for a spot whose elevation is not known: a typical western road


class SyntheticWeatherProvider:
    source = "synthetic"

    def __init__(self, anchor: datetime) -> None:
        self._anchor_ts = int(anchor.timestamp())
        self._first_stamp = self._anchor_ts - self._anchor_ts % 3600 - HOURS_BEFORE * 3600
        self._stamps = tuple(self._first_stamp + 3600 * k for k in range(HOURS_BEFORE + HOURS_AFTER + 1))

    def series(self, cells: Iterable[Cell], deadline: Deadline | None = None) -> dict[Cell, WeatherSeries]:
        return {cell: self._series_at(*cell_center(cell), None, detail=False) for cell in set(cells)}

    def spot_series(
        self, spots: Iterable[Spot], deadline: Deadline | None = None
    ) -> dict[Spot, WeatherSeries]:
        return {
            spot: self._series_at(
                *spot_center(spot), None if spot.elev_m == NO_ELEVATION else float(spot.elev_m), detail=True
            )
            for spot in set(spots)
        }

    def run_info(self, deadline: Deadline | None = None) -> WeatherRun:
        """A model run that started in the previous full hour, so that the demo always reads "fresh"."""
        init = self._anchor_ts - self._anchor_ts % 3600 - 3600
        return WeatherRun(init, init + 3000)

    def _series_at(self, lat: float, lon: float, elev_m: float | None, *, detail: bool) -> WeatherSeries:
        # Spatial factors are fixed per place; only the time factor changes with the stamp.
        wind_space, snow_space, rain_space = (
            storm.amplitude * storm.space(haversine_mi(lat, lon, storm.lat, storm.lon))
            for storm in (WYOMING_WIND, COLORADO_SNOW, UTAH_RAIN)
        )
        wind, gust, rain, snow = [], [], [], []
        temp, apparent, code, visibility, pop, freezing = [], [], [], [], [], []
        elevation = DEFAULT_ELEVATION_M if elev_m is None else elev_m
        for stamp in self._stamps:
            t = (stamp - self._anchor_ts) / 3600
            w = BASE_WIND_KMH + wind_space * WYOMING_WIND.time(t)
            wind.append(round(w, 1))
            gust.append(round(max(BASE_GUST_KMH, GUST_FACTOR * w), 1))
            snow_cm = snow_space * COLORADO_SNOW.time(t)
            rain_mm = rain_space * UTAH_RAIN.time(t)
            snow.append(round(snow_cm, 2))
            rain.append(round(rain_mm, 1))
            if detail:
                # A cold base that follows latitude, elevation and the hour of day, cooled by the storms.
                local_hour = (stamp / 3600 + lon / 15) % 24
                base_c = (
                    9
                    - 0.45 * (lat - 35)
                    - 6.5 * elevation / 1000
                    + 3 * math.sin((local_hour - 9) * math.pi / 12)
                )
                temp_c = _coherent_temp(base_c - 0.35 * snow_cm - 0.1 * rain_mm, snow_cm, rain_mm)
                temp.append(temp_c)
                apparent.append(round(temp_c - 0.15 * max(w - 8, 0), 1))
                code.append(_synthetic_code(snow_cm, rain_mm, w, temp_c))
                visibility.append(_visibility_m(snow_cm, rain_mm))
                pop.append(min(100, round(5 + 22 * snow_cm + 5 * rain_mm)))
                # The height of the 0 C level follows from the temperature at the road (6.5 C per km): below
                # the road when it is freezing there, above it when it is not.
                freezing.append(round(elevation + 1000 * temp_c / 6.5, -1))
        zeros = (0.0,) * len(self._stamps)
        extras = (
            (tuple(temp), tuple(apparent), tuple(code), tuple(visibility), tuple(pop), tuple(freezing))
            if detail
            else ()
        )
        return WeatherSeries(
            self._stamps,
            tuple(wind),
            tuple(gust),
            tuple(rain),
            zeros,
            tuple(snow),
            *extras,
            fetched_ts=self._anchor_ts if detail else 0,
        )


SNOW_COLD_C = -0.5  # snow falls in the cold ...
RAIN_WARM_C = 1.0  # ... and rain in the warm: a storm never brings heavy rain at 20 F


def _coherent_temp(temp_c: float, snow_cm: float, rain_mm: float) -> float:
    """The road temperature, pulled to the side of freezing that the dominant precipitation needs.

    The amounts of the two storms are tuned for the risk rules and stay as they are; what is made to agree
    is the weather around them. Snow is about 10 cm for every 10 mm of water, so the storm that carries more
    water decides whether the air is above or below freezing.
    """
    if max(snow_cm, rain_mm) < 0.05:
        return round(temp_c, 1)
    if snow_cm >= rain_mm:
        return round(min(temp_c, SNOW_COLD_C), 1)
    return round(max(temp_c, RAIN_WARM_C), 1)


def _visibility_m(snow_cm: float, rain_mm: float) -> float:
    """Visibility falls with the rate of snow (under a mile in heavy snow) and, less, of rain."""
    clear = 24140.0
    return max(300.0, round(min(clear / (1 + 6 * snow_cm), clear / (1 + 0.45 * rain_mm)), -2))


def _synthetic_code(snow_cm: float, rain_mm: float, wind_kmh: float, temp_c: float) -> int:
    """A WMO code from the dominant precipitation and the temperature (calm hours are clear or cloudy)."""
    if snow_cm >= rain_mm and temp_c <= 0.5:
        if snow_cm >= 2.5:
            return 75
        if snow_cm >= 0.8:
            return 73
        if snow_cm >= 0.05:
            return 71
    if rain_mm >= 0.1 and temp_c > 0.5:
        if rain_mm >= 7:
            return 65
        if rain_mm >= 2.5:
            return 63
        return 61
    return 2 if wind_kmh > 30 else 1
