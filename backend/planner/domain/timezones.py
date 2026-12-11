"""Time zones of the places on a trip.

The forecast provider reports the IANA zone of every location (`timezone=auto`), and that is what the plan
uses. This module holds only what is needed around it: checking a zone name, and a coarse estimate for the
cases where the provider gave none (the recorded demo trips and the "Demo storm", whose weather is made up).
"""

from __future__ import annotations

from functools import lru_cache
from zoneinfo import available_timezones


@lru_cache(maxsize=1)
def _known() -> frozenset[str]:
    return frozenset(available_timezones())


def valid_zone(name: object) -> str | None:
    """The name when it is a known IANA zone, else None (a provider answer is never trusted blindly)."""
    return name if isinstance(name, str) and len(name) <= 64 and name in _known() else None


def estimate_zone(lat: float, lon: float) -> str:
    """A rough US and southern-Canada zone from the position alone. Right for the big cities and most of
    the road network, wrong near some borders (the Central/Eastern line in Kentucky and Indiana). It is
    only a fallback and the response says so (`tz_source: "estimated"`).
    """
    if 31.3 < lat < 37.0 and -114.8 < lon < -109.0:
        return "America/Phoenix"  # Arizona does not change its clocks
    if lat >= 46.4 and -117.3 < lon <= -115.9:
        return "America/Los_Angeles"  # the Idaho panhandle (Coeur d'Alene, Lewiston) keeps Pacific time
    if lat >= 42.0 and -117.0 < lon <= -111.0:
        return "America/Boise"  # southern Idaho and western Montana follow Mountain time
    if lon > -85.0:
        return "America/New_York"
    if lon > -102.0:
        return "America/Chicago"
    if lon > -114.5:
        return "America/Denver"
    return "America/Los_Angeles"
