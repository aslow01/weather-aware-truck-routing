"""Synthetic storms for fixture mode and the demo scenario.

Returns the same raw metric series as the Open-Meteo client, so unit conversion and slot logic run unchanged.
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime

from ..domain.geometry import haversine_mi
from .base import Cell, Deadline, WeatherSeries
from .open_meteo import cell_center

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


class SyntheticWeatherProvider:
    source = "synthetic"

    def __init__(self, anchor: datetime) -> None:
        self._anchor_ts = int(anchor.timestamp())
        self._first_stamp = self._anchor_ts - self._anchor_ts % 3600 - HOURS_BEFORE * 3600
        self._stamps = tuple(self._first_stamp + 3600 * k for k in range(HOURS_BEFORE + HOURS_AFTER + 1))

    def series(self, cells: Iterable[Cell], deadline: Deadline | None = None) -> dict[Cell, WeatherSeries]:
        return {cell: self._cell_series(cell) for cell in set(cells)}

    def _cell_series(self, cell: Cell) -> WeatherSeries:
        lat, lon = cell_center(cell)
        # Spatial factors are fixed per cell; only the time factor changes with the stamp.
        wind_space, snow_space, rain_space = (
            storm.amplitude * storm.space(haversine_mi(lat, lon, storm.lat, storm.lon))
            for storm in (WYOMING_WIND, COLORADO_SNOW, UTAH_RAIN)
        )
        wind, gust, rain, snow = [], [], [], []
        for stamp in self._stamps:
            t = (stamp - self._anchor_ts) / 3600
            w = BASE_WIND_KMH + wind_space * WYOMING_WIND.time(t)
            wind.append(round(w, 1))
            gust.append(round(max(BASE_GUST_KMH, GUST_FACTOR * w), 1))
            snow.append(round(snow_space * COLORADO_SNOW.time(t), 2))
            rain.append(round(rain_space * UTAH_RAIN.time(t), 1))
        zeros = (0.0,) * len(self._stamps)
        return WeatherSeries(self._stamps, tuple(wind), tuple(gust), tuple(rain), zeros, tuple(snow))
