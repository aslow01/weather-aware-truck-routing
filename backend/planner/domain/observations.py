"""What a National Weather Service station reports right now, in the units and words of the plan.

The forecast model is a grid; a person standing at the origin cares about the thermometer at the airport.
Pure functions: they read a station's `observations/latest` body and say nothing when it is old, empty or
odd. Numbers outside what a thermometer or anemometer can read are not trusted.
"""

from __future__ import annotations

import math
import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from .units import c_to_f, kmh_to_mph, m_to_mi, rhu, trunc

MAX_AGE_S = 2 * 3600  # an older report is not "now"
CLEAR_VISIBILITY_MI = 9.95  # METAR "10SM" is 16,090 m, a hair under 10 miles
_STATION = re.compile(r"^[A-Z0-9]{3,6}$")

# NWS `presentWeather[].weather` -> (condition when light or unmarked, when heavy). Intensity "light" and
# "heavy" refine rain and snow; the first listed kind that matches wins, the worst first.
_PRESENT: tuple[tuple[str, str, str, str], ...] = (
    # weather, light, plain, heavy
    ("thunderstorms", "thunderstorm", "thunderstorm", "thunderstorm"),
    ("freezing_rain", "freezing_rain", "freezing_rain", "freezing_rain"),
    ("freezing_drizzle", "freezing_drizzle", "freezing_drizzle", "freezing_drizzle"),
    ("freezing_fog", "freezing_fog", "freezing_fog", "freezing_fog"),
    ("snow", "snow_light", "snow", "snow_heavy"),
    ("snow_showers", "snow_light", "snow", "snow_heavy"),
    ("snow_grains", "snow_light", "snow_light", "snow"),
    ("ice_pellets", "snow_light", "snow", "snow_heavy"),
    ("rain", "rain_light", "rain", "rain_heavy"),
    ("rain_showers", "rain_light", "rain", "rain_heavy"),
    ("drizzle", "drizzle", "drizzle", "drizzle"),
    ("fog_mist", "fog", "fog", "fog"),
    ("fog", "fog", "fog", "fog"),
)
_CLOUDS = {"CLR": "clear", "SKC": "clear", "FEW": "clear", "SCT": "partly_cloudy", "BKN": "partly_cloudy"}
_OVERCAST = {"OVC", "VV"}
_TEXT_WORDS: tuple[tuple[str, str], ...] = (
    ("thunder", "thunderstorm"),
    ("freezing rain", "freezing_rain"),
    ("freezing drizzle", "freezing_drizzle"),
    ("freezing fog", "freezing_fog"),
    ("heavy snow", "snow_heavy"),
    ("light snow", "snow_light"),
    ("snow", "snow"),
    ("heavy rain", "rain_heavy"),
    ("light rain", "rain_light"),
    ("rain", "rain"),
    ("drizzle", "drizzle"),
    ("fog", "fog"),
    ("overcast", "overcast"),
    ("cloudy", "partly_cloudy"),
    ("clear", "clear"),
    ("fair", "clear"),
)


@dataclass(frozen=True)
class Observation:
    station: str
    observed_ts: int
    temp_f: int
    feels_like_f: int
    condition: str | None
    visibility_mi: float | None
    wind_mph: int
    gust_mph: int | None


def station_ids(body: Any, limit: int = 4) -> list[str]:
    """Identifiers of the first stations of a `gridpoints/.../stations` answer (the nearest come first)."""
    features = body.get("features") if isinstance(body, Mapping) else None
    found: list[str] = []
    for feature in features if isinstance(features, list) else []:
        props = feature.get("properties") if isinstance(feature, Mapping) else None
        ident = props.get("stationIdentifier") if isinstance(props, Mapping) else None
        if isinstance(ident, str) and _STATION.match(ident) and ident not in found:
            found.append(ident)
        if len(found) >= limit:
            break
    return found


def _value(props: Mapping[str, Any], key: str) -> float | None:
    item = props.get(key)
    value = item.get("value") if isinstance(item, Mapping) else None
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        return None
    return float(value)


def _timestamp(value: Any) -> int | None:
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return int(moment.timestamp())


def condition_of(props: Mapping[str, Any]) -> str | None:
    """The plan's condition key from the present weather, else the sky, else the station's own words."""
    present = props.get("presentWeather")
    for entry in present if isinstance(present, list) else []:
        if not isinstance(entry, Mapping):
            continue
        weather, intensity = entry.get("weather"), entry.get("intensity")
        for kind, light, plain, heavy in _PRESENT:
            if weather == kind:
                return light if intensity == "light" else heavy if intensity == "heavy" else plain
    layers = props.get("cloudLayers")
    amounts = (
        [
            layer.get("amount")
            for layer in layers
            if isinstance(layer, Mapping) and isinstance(layer.get("amount"), str)
        ]
        if isinstance(layers, list)
        else []
    )
    if any(a in _OVERCAST for a in amounts):
        return "overcast"
    for amount in ("BKN", "SCT", "FEW", "CLR", "SKC"):
        if amount in amounts:
            return _CLOUDS[amount]
    text = props.get("textDescription")
    if isinstance(text, str):
        lowered = text.casefold()
        for needle, key in _TEXT_WORDS:
            if needle in lowered:
                return key
    if isinstance(layers, list) and not layers:
        return "clear"  # a METAR "CLR" or "SKC" has no cloud layers to list
    return None


def parse_observation(body: Any, now_ts: int) -> Observation | None:
    """A fresh report with a temperature, or None. `now_ts` is the clock of the plan (unix seconds)."""
    props = body.get("properties") if isinstance(body, Mapping) else None
    if not isinstance(props, Mapping):
        return None
    station = props.get("stationId")
    observed = _timestamp(props.get("timestamp"))
    temp_c = _value(props, "temperature")
    if not isinstance(station, str) or not _STATION.match(station) or observed is None or temp_c is None:
        return None
    if not -90 <= temp_c <= 60 or not 0 <= now_ts - observed <= MAX_AGE_S:
        return None
    feels_c = _value(props, "windChill")
    if feels_c is None:
        feels_c = _value(props, "heatIndex")
    wind_kmh = _value(props, "windSpeed")
    gust_kmh = _value(props, "windGust")
    visibility_m = _value(props, "visibility")
    visibility = None
    if visibility_m is not None and visibility_m >= 0:
        miles = m_to_mi(visibility_m)
        visibility = None if miles >= CLEAR_VISIBILITY_MI else float(trunc(miles, "0.1"))
    return Observation(
        station=station,
        observed_ts=observed,
        temp_f=int(rhu(c_to_f(temp_c), 1)),
        feels_like_f=int(rhu(c_to_f(temp_c if feels_c is None else feels_c), 1)),
        condition=condition_of(props),
        visibility_mi=visibility,
        wind_mph=int(trunc(kmh_to_mph(wind_kmh), 1)) if wind_kmh is not None and wind_kmh >= 0 else 0,
        gust_mph=int(trunc(kmh_to_mph(gust_kmh), 1)) if gust_kmh is not None and gust_kmh >= 0 else None,
    )
