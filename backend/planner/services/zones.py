"""Time zone of every checkpoint: the forecast provider's zone of its location, else an estimate."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace

from ..domain.models import Checkpoint, SamplePoint
from ..domain.timezones import estimate_zone, valid_zone


def attach_zones(
    evaluated: list[list[Checkpoint]], series_of: Callable[[SamplePoint], object]
) -> list[list[Checkpoint]]:
    """Each checkpoint with its own `tz`, so the page can write every ETA in the local time of the place.

    `series_of(point)` returns the forecast series of the checkpoint's location; its `tz` (from
    `timezone=auto`) wins. Synthetic series carry none, and the estimate stands in for them.
    """
    zoned: list[list[Checkpoint]] = []
    for checkpoints in evaluated:
        row = []
        for cp in checkpoints:
            zone = valid_zone(getattr(series_of(cp.point), "tz", None))
            row.append(replace(cp, tz=zone or estimate_zone(cp.point.lat, cp.point.lon)))
        zoned.append(row)
    return zoned
