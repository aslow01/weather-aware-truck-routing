"""Which US states a route may touch, from rough bounding boxes (for the NWS alert query).

Only used to ask the National Weather Service for the alerts of those states (`area=CO,UT,WY`). A box is
padded and boxes overlap at the borders on purpose: a state asked for by mistake only adds a few alerts that
the zone intersection then discards, while a state left out would hide its alerts.
"""

from __future__ import annotations

from collections.abc import Iterable

PAD_DEG = 0.3

# (south, north, west, east) in degrees. Rounded outward from the states' true extremes.
_BOXES: dict[str, tuple[float, float, float, float]] = {
    "AL": (30.2, 35.0, -88.5, -84.9),
    "AK": (54.5, 71.5, -170.0, -129.9),  # the mainland and the panhandle; the Aleutians cross the date line
    "HI": (18.8, 22.3, -160.3, -154.7),
    "AZ": (31.3, 37.0, -114.8, -109.0),
    "AR": (33.0, 36.5, -94.6, -89.6),
    "CA": (32.5, 42.0, -124.4, -114.1),
    "CO": (37.0, 41.0, -109.05, -102.04),
    "CT": (41.0, 42.05, -73.73, -71.8),
    "DE": (38.45, 39.84, -75.8, -75.0),
    "DC": (38.79, 38.99, -77.12, -76.91),
    "FL": (24.5, 31.0, -87.65, -80.0),
    "GA": (30.35, 35.0, -85.6, -80.8),
    "ID": (42.0, 49.0, -117.25, -111.0),
    "IL": (36.97, 42.5, -91.5, -87.5),
    "IN": (37.77, 41.76, -88.1, -84.8),
    "IA": (40.37, 43.5, -96.64, -90.14),
    "KS": (37.0, 40.0, -102.05, -94.6),
    "KY": (36.5, 39.15, -89.6, -81.96),
    "LA": (28.9, 33.0, -94.05, -88.8),
    "ME": (43.06, 47.46, -71.1, -66.9),
    "MD": (37.9, 39.72, -79.5, -75.0),
    "MA": (41.2, 42.9, -73.5, -69.9),
    "MI": (41.7, 48.3, -90.4, -82.1),
    "MN": (43.5, 49.4, -97.24, -89.5),
    "MS": (30.17, 35.0, -91.65, -88.1),
    "MO": (35.99, 40.61, -95.77, -89.1),
    "MT": (44.36, 49.0, -116.05, -104.04),
    "NE": (40.0, 43.0, -104.05, -95.3),
    "NV": (35.0, 42.0, -120.0, -114.04),
    "NH": (42.7, 45.3, -72.56, -70.6),
    "NJ": (38.93, 41.36, -75.56, -73.89),
    "NM": (31.33, 37.0, -109.05, -103.0),
    "NY": (40.5, 45.01, -79.76, -71.85),
    "NC": (33.84, 36.59, -84.32, -75.46),
    "ND": (45.93, 49.0, -104.05, -96.55),
    "OH": (38.4, 41.98, -84.82, -80.52),
    "OK": (33.62, 37.0, -103.0, -94.43),
    "OR": (42.0, 46.3, -124.6, -116.46),
    "PA": (39.72, 42.27, -80.52, -74.69),
    "RI": (41.15, 42.02, -71.9, -71.1),
    "SC": (32.03, 35.22, -83.35, -78.54),
    "SD": (42.48, 45.95, -104.06, -96.44),
    "TN": (34.98, 36.68, -90.31, -81.65),
    "TX": (25.84, 36.5, -106.65, -93.5),
    "UT": (37.0, 42.0, -114.05, -109.04),
    "VT": (42.73, 45.02, -73.44, -71.46),
    "VA": (36.54, 39.47, -83.68, -75.24),
    "WA": (45.54, 49.0, -124.8, -116.92),
    "WV": (37.2, 40.64, -82.64, -77.72),
    "WI": (42.49, 47.1, -92.89, -86.8),
    "WY": (41.0, 45.0, -111.06, -104.05),
}
STATE_CODES = frozenset(_BOXES)


def states_crossed(points: Iterable[tuple[float, float]]) -> tuple[str, ...]:
    """Sorted codes of the states whose padded box holds at least one of the (lat, lon) points."""
    found: set[str] = set()
    for lat, lon in points:
        for code, (south, north, west, east) in _BOXES.items():
            if south - PAD_DEG <= lat <= north + PAD_DEG and west - PAD_DEG <= lon <= east + PAD_DEG:
                found.add(code)
    return tuple(sorted(found))
