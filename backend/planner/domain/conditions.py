"""Sky and precipitation words from WMO weather codes, and which of two hours is worse.

Open-Meteo reports a WMO code per hour. The app shows one short key (`snow_heavy`) that the interface
translates. Several codes share a key, so the table is small. `ICE_CODES` are the codes of freezing rain
and freezing drizzle, which glaze roads even when no `rain` amount is reported.
"""

from __future__ import annotations

# Every code of the WMO table that Open-Meteo documents (28 of them) -> condition key.
CONDITION_BY_CODE: dict[int, str] = {
    0: "clear",
    1: "clear",  # mainly clear
    2: "partly_cloudy",
    3: "overcast",
    45: "fog",
    48: "freezing_fog",  # depositing rime fog
    51: "drizzle",
    53: "drizzle",
    55: "drizzle",
    56: "freezing_drizzle",
    57: "freezing_drizzle",
    61: "rain_light",
    63: "rain",
    65: "rain_heavy",
    66: "freezing_rain",
    67: "freezing_rain",
    71: "snow_light",
    73: "snow",
    75: "snow_heavy",
    77: "snow_light",  # snow grains
    80: "rain_light",  # rain showers: slight
    81: "rain",
    82: "rain_heavy",  # violent
    85: "snow_light",  # snow showers: slight
    86: "snow_heavy",
    95: "thunderstorm",
    96: "thunderstorm",  # with hail
    99: "thunderstorm",
}

# Increasing hazard for a truck: the later key wins when two hours disagree.
SEVERITY_ORDER: tuple[str, ...] = (
    "clear",
    "partly_cloudy",
    "overcast",
    "drizzle",
    "rain_light",
    "fog",
    "rain",
    "snow_light",
    "freezing_fog",
    "rain_heavy",
    "freezing_drizzle",
    "snow",
    "freezing_rain",
    "snow_heavy",
    "thunderstorm",
)
_RANK = {key: i for i, key in enumerate(SEVERITY_ORDER)}

ICE_CODES = frozenset({56, 57, 66, 67})


def condition_key(code: object) -> str | None:
    """The condition key of a WMO code; ``None`` for a missing or unknown code."""
    if isinstance(code, bool) or not isinstance(code, int | float):
        return None
    if code != code or code != int(code):  # NaN or a fraction
        return None
    return CONDITION_BY_CODE.get(int(code))


def severity_rank(key: str | None) -> int:
    """Position of a condition key in `SEVERITY_ORDER`; ``-1`` for an unknown key."""
    return -1 if key is None else _RANK[key]
