"""Is the sun up at a place and time? NOAA's low-precision solar position (about a minute of accuracy).

No third-party package and no network: the answer depends only on latitude, longitude and the instant, so
it is the same in fixture mode and live mode. "Day" means the sun's centre is above -0.833 degrees (the
usual sunrise and sunset definition, which allows for the sun's radius and refraction).
"""

from __future__ import annotations

import math

SUNRISE_ELEVATION_DEG = -0.833
_UNIX_EPOCH_JD = 2440587.5


def sun_elevation_deg(lat: float, lon: float, ts: float) -> float:
    """Elevation of the sun's centre above the horizon, in degrees, at unix second ``ts``."""
    jd = ts / 86400.0 + _UNIX_EPOCH_JD
    t = (jd - 2451545.0) / 36525.0  # Julian centuries since J2000
    mean_long = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360
    mean_anom = 357.52911 + t * (35999.05029 - 0.0001537 * t)
    ecc = 0.016708634 - t * (0.000042037 + 0.0000001267 * t)
    anom_rad = math.radians(mean_anom)
    center = (
        math.sin(anom_rad) * (1.914602 - t * (0.004817 + 0.000014 * t))
        + math.sin(2 * anom_rad) * (0.019993 - 0.000101 * t)
        + math.sin(3 * anom_rad) * 0.000289
    )
    true_long = mean_long + center
    omega = 125.04 - 1934.136 * t
    apparent_long = true_long - 0.00569 - 0.00478 * math.sin(math.radians(omega))
    mean_obliq = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60
    obliq = mean_obliq + 0.00256 * math.cos(math.radians(omega))
    declination = math.asin(math.sin(math.radians(obliq)) * math.sin(math.radians(apparent_long)))
    y = math.tan(math.radians(obliq) / 2) ** 2
    long_rad = math.radians(mean_long)
    equation_min = 4 * math.degrees(
        y * math.sin(2 * long_rad)
        - 2 * ecc * math.sin(anom_rad)
        + 4 * ecc * y * math.sin(anom_rad) * math.cos(2 * long_rad)
        - 0.5 * y * y * math.sin(4 * long_rad)
        - 1.25 * ecc * ecc * math.sin(2 * anom_rad)
    )
    minutes_utc = (ts % 86400) / 60.0
    true_solar_min = (minutes_utc + equation_min + 4 * lon) % 1440
    hour_angle = math.radians(true_solar_min / 4 - 180)
    lat_rad = math.radians(lat)
    cos_hour = math.cos(hour_angle)
    sin_elev = (
        math.sin(lat_rad) * math.sin(declination) + math.cos(lat_rad) * math.cos(declination) * cos_hour
    )
    return math.degrees(math.asin(max(-1.0, min(1.0, sin_elev))))


def is_day(lat: float, lon: float, ts: float) -> bool:
    return sun_elevation_deg(lat, lon, ts) > SUNRISE_ELEVATION_DEG
