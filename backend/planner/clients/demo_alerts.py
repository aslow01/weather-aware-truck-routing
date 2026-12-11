"""Made-up NWS alerts that match the made-up storms of the demo scenario and of fixture mode.

The demo storms (`synthetic_weather`) are not real weather, so no real alert describes them. These two
alerts, a wind warning where the wind storm is and a snow warning where the snow storm is, let the page show
what an alert looks like on the route without waiting for a real one. They say "Demo" as sender and in the
headline, and carry no link.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Any

from ..clients.base import Deadline
from .synthetic_weather import COLORADO_SNOW, WYOMING_WIND, Storm

HALF_LAT = 0.7  # degrees: about 48 miles each way
HALF_LON = 0.9


def _box(storm: Storm) -> dict[str, Any]:
    south, north = storm.lat - HALF_LAT, storm.lat + HALF_LAT
    west, east = storm.lon - HALF_LON, storm.lon + HALF_LON
    ring = [[west, south], [east, south], [east, north], [west, north], [west, south]]
    return {"type": "Polygon", "coordinates": [ring]}


def _feature(
    anchor: datetime, key: str, event: str, severity: str, storm: Storm, text: str
) -> dict[str, Any]:
    start = anchor + timedelta(hours=storm.peak_h - 3)
    end = anchor + timedelta(hours=storm.peak_h + 5)
    return {
        "type": "Feature",
        "geometry": _box(storm),
        "properties": {
            "id": f"demo-{key}",
            "event": event,
            "severity": severity,
            "status": "Actual",
            "messageType": "Alert",
            "headline": f"Demo storm: {event}. {text} (made-up data)",
            "areaDesc": "Demo storm area",
            "senderName": "Demo",
            "onset": start.isoformat(),
            "effective": start.isoformat(),
            "ends": end.isoformat(),
            "expires": end.isoformat(),
            "affectedZones": [],
        },
    }


def demo_alerts_body(anchor: datetime) -> dict[str, Any]:
    """An `/alerts/active` body with the two demo alerts, timed from the demo's anchor hour."""
    return {
        "features": [
            _feature(anchor, "wind", "High Wind Warning", "Severe", WYOMING_WIND, "Gusts to 70 mph."),
            _feature(anchor, "snow", "Winter Storm Warning", "Severe", COLORADO_SNOW, "Heavy snow."),
        ]
    }


class DemoNwsTransport:
    """Only the demo alerts, whatever the states asked for. There are no zones to fetch."""

    def __init__(self, anchor: datetime) -> None:
        self._anchor = anchor

    def alerts(self, areas: Sequence[str], deadline: Deadline) -> dict[str, Any]:
        return demo_alerts_body(self._anchor)

    def zone(self, zone_id: str, deadline: Deadline) -> dict[str, Any] | None:
        return None

    def stations(self, lat: float, lon: float, deadline: Deadline) -> dict[str, Any] | None:
        return None  # made-up storms: no real thermometer to contradict them

    def observation(self, station: str, deadline: Deadline) -> dict[str, Any] | None:
        return None
