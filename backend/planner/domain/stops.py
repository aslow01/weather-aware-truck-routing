"""Truck-relevant places near a point, from OpenStreetMap (Overpass) elements.

Pure functions: no network, no Django. Overpass data is written by volunteers, so every element is
treated as hostile input: anything malformed is skipped, text is cleaned and bounded, and the result is
plain data that the front end renders as text only.

Kinds, strongest first: `truck_stop` (amenity=truck_stop), `service_area` (highway=services),
`rest_area` (highway=rest_area), `fuel` (amenity=fuel that says trucks fit: hgv=yes|designated or
fuel:HGV_diesel=yes), `parking` (amenity=parking with hgv=yes|designated or a truck capacity).
A place tagged for several kinds takes the strongest one.
"""

from __future__ import annotations

import math
import unicodedata
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from .geometry import haversine_mi
from .units import rhu

KINDS: tuple[str, ...] = ("truck_stop", "service_area", "rest_area", "fuel", "parking")
_RANK = {kind: i for i, kind in enumerate(KINDS)}
# What each need accepts. "any" is everything; a rest stop must have somewhere to park; a fuel stop, diesel.
NEEDS: dict[str, tuple[str, ...]] = {
    "any": KINDS,
    "rest": ("truck_stop", "service_area", "rest_area", "parking"),
    "fuel": ("truck_stop", "service_area", "fuel"),
}

OSM_TYPES = ("node", "way", "relation")
MAX_TEXT = 80
DUPLICATE_MI = 0.1
_HGV_OK = ("yes", "designated")
_BAD_ACCESS = ("private", "no")


def clean_text(value: Any) -> str | None:
    """A tag value as short plain text: no control or format characters, collapsed spaces, <= 80 chars."""
    if not isinstance(value, str):
        return None
    text = unicodedata.normalize("NFC", value)
    text = "".join(ch for ch in text if unicodedata.category(ch) not in ("Cc", "Cf"))
    text = " ".join(text.split())[:MAX_TEXT].strip()
    return text or None


def _tag(tags: Mapping[str, Any], key: str) -> str:
    value = tags.get(key)
    return value.strip().lower() if isinstance(value, str) else ""


def classify(tags: Mapping[str, Any]) -> str | None:
    """The strongest truck-relevant kind of a tag set, or None when the place is not one (or is closed)."""
    if _tag(tags, "access") in _BAD_ACCESS:
        return None
    hgv = _tag(tags, "hgv")
    if _tag(tags, "amenity") == "truck_stop":
        return "truck_stop"
    if _tag(tags, "highway") == "services":
        return "service_area"
    if _tag(tags, "highway") == "rest_area":
        return "rest_area"
    if _tag(tags, "amenity") == "fuel" and (hgv in _HGV_OK or _tag(tags, "fuel:HGV_diesel") == "yes"):
        return "fuel"
    if _tag(tags, "amenity") == "parking" and hgv != "no" and (hgv in _HGV_OK or _spaces(tags) is not None):
        return "parking"
    return None


def _yes_no(tags: Mapping[str, Any], key: str) -> bool | None:
    value = _tag(tags, key)
    if value == "yes":
        return True
    if value == "no":
        return False
    return None


def _spaces(tags: Mapping[str, Any]) -> int | None:
    value = tags.get("capacity:hgv")
    if isinstance(value, str) and value.strip().isascii() and value.strip().isdigit():
        number = int(value.strip())
        return number if 0 < number < 10_000 else None
    return None


def _coordinates(element: Mapping[str, Any]) -> tuple[float, float] | None:
    source = element if "lat" in element else element.get("center")
    if not isinstance(source, Mapping):
        return None
    lat, lon = source.get("lat"), source.get("lon")
    if isinstance(lat, bool) or isinstance(lon, bool) or not isinstance(lat, int | float):
        return None
    if not isinstance(lon, int | float):
        return None
    if not (math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
        return None
    return float(lat), float(lon)


def _candidate(element: Any) -> dict[str, Any] | None:
    if not isinstance(element, Mapping):
        return None
    osm_type, osm_id = element.get("type"), element.get("id")
    if osm_type not in OSM_TYPES or isinstance(osm_id, bool) or not isinstance(osm_id, int) or osm_id <= 0:
        return None
    tags = element.get("tags")
    if not isinstance(tags, Mapping):
        return None
    kind = classify(tags)
    where = _coordinates(element)
    if kind is None or where is None:
        return None
    hgv = _tag(tags, "hgv")
    return {
        "id": f"{osm_type}/{osm_id}",
        "kind": kind,
        "name": clean_text(tags.get("name")),
        "brand": clean_text(tags.get("brand")),
        "lat": float(rhu(where[0], "0.00001")),
        "lon": float(rhu(where[1], "0.00001")),
        "hgv": hgv if hgv in (*_HGV_OK, "no") else "unknown",
        "hgv_diesel": _yes_no(tags, "fuel:HGV_diesel"),
        "hgv_spaces": _spaces(tags),
        "toilets": _yes_no(tags, "toilets"),
        "shower": _yes_no(tags, "shower"),
        "open_24_7": True if _tag(tags, "opening_hours") == "24/7" else None,
        "osm_url": f"https://www.openstreetmap.org/{osm_type}/{osm_id}",
    }


def _sort_key(candidate: Mapping[str, Any]) -> tuple[Any, ...]:
    return (_RANK[candidate["kind"]], candidate["id"])


def _collapse_duplicates(items: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """The same place mapped twice (a node inside a service-area way): keep the strongest, drop the rest."""
    kept: list[dict[str, Any]] = []
    for item in sorted(items, key=_sort_key):
        name = (item["name"] or "").casefold()
        twin = name and any(
            (other["name"] or "").casefold() == name
            and haversine_mi(item["lat"], item["lon"], other["lat"], other["lon"]) < DUPLICATE_MI
            for other in kept
        )
        if not twin:
            kept.append(item)
    keep_ids = {item["id"] for item in kept}
    return [item for item in items if item["id"] in keep_ids]  # the original order


def parse_overpass(body: Any) -> list[dict[str, Any]]:
    """Candidates (no distance yet) from an Overpass body. Raises ValueError when it has no elements."""
    if not isinstance(body, Mapping) or not isinstance(body.get("elements"), list):
        raise ValueError("not an Overpass answer")
    seen: set[str] = set()
    found: list[dict[str, Any]] = []
    for element in body["elements"]:
        candidate = _candidate(element)
        if candidate is not None and candidate["id"] not in seen:
            seen.add(candidate["id"])
            found.append(candidate)
    return _collapse_duplicates(found)


def find_nearby(
    candidates: Iterable[Mapping[str, Any]],
    lat: float,
    lon: float,
    radius_mi: float,
    limit: int,
    need: str = "any",
) -> list[dict[str, Any]]:
    """Candidates within `radius_mi` of the point, nearest first (ties: kind, then id), with `distance_mi`."""
    allowed = NEEDS[need]
    ranked = []
    for candidate in candidates:
        if candidate["kind"] not in allowed:
            continue
        distance = haversine_mi(lat, lon, candidate["lat"], candidate["lon"])
        if distance <= radius_mi:
            ranked.append((distance, candidate))
    ranked.sort(key=lambda pair: (float(rhu(pair[0], "0.1")), *_sort_key(pair[1])))
    return [{**c, "distance_mi": float(rhu(d, "0.1"))} for d, c in ranked[:limit]]
