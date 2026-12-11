"""Names of mountain passes near high points, from OpenStreetMap (Overpass) elements.

Pure functions. OSM names come from volunteers: they are cleaned and bounded with the same helper as the
truck stops, and only plain text leaves this module.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from .geometry import haversine_mi
from .stops import clean_text

PASS_RADIUS_M = 5000  # how far from the crest a named pass may be (it is a point on the road, not the crest)
PASS_MATCH_MI = 3.1
SADDLE_MATCH_MI = 2.0


def _coords(element: Mapping[str, Any]) -> tuple[float, float] | None:
    source = element if "lat" in element else element.get("center")
    if not isinstance(source, Mapping):
        return None
    lat, lon = source.get("lat"), source.get("lon")
    for value in (lat, lon):
        if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
            return None
    return float(lat), float(lon)


def parse_passes(body: Any) -> list[tuple[str, str, float, float]]:
    """``(kind, name, lat, lon)`` for each named pass (`mountain_pass=yes`) or saddle in an Overpass body.

    Raises ``ValueError`` when the body is not an Overpass answer. The English name wins over the local one.
    """
    if not isinstance(body, dict) or not isinstance(body.get("elements"), list):
        raise ValueError("not an Overpass answer")
    found = []
    for element in body["elements"]:
        if not isinstance(element, dict) or not isinstance(element.get("tags"), dict):
            continue
        tags = element["tags"]
        kind = (
            "pass"
            if tags.get("mountain_pass") == "yes"
            else "saddle"
            if tags.get("natural") == "saddle"
            else ""
        )
        name = clean_text(tags.get("name:en")) or clean_text(tags.get("name"))
        coords = _coords(element)
        if kind and name and coords:
            found.append((kind, name, coords[0], coords[1]))
    return found


def match_names(
    points: Iterable[tuple[float, float]], passes: Sequence[tuple[str, str, float, float]]
) -> dict[tuple[float, float], str]:
    """The nearest named pass within 3.1 miles of each point, else the nearest named saddle within 2."""
    names: dict[tuple[float, float], str] = {}
    for point in points:
        best: tuple[int, float, str] | None = None
        for kind, name, lat, lon in passes:
            distance = haversine_mi(point[0], point[1], lat, lon)
            limit = PASS_MATCH_MI if kind == "pass" else SADDLE_MATCH_MI
            if distance > limit:
                continue
            candidate = (0 if kind == "pass" else 1, distance, name)
            if best is None or candidate < best:
                best = candidate
        if best is not None:
            names[point] = best[2]
    return names
