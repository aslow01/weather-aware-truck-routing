"""Advisories: things worth a driver's attention that do not change the risk level or the score.

`ice_possible`, `high_gusts`, `low_visibility` and `snow_on_pass` are decided per checkpoint, then joined
into stretches of road; `non_interstate` comes from the road names of the router. The recommendation never
reads any of them: the take-home rule tables and the ranking stay exactly as they were.
"""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal

from .models import Checkpoint
from .units import c_to_f

ICE = "ice_possible"
GUSTS = "high_gusts"
LOW_VISIBILITY = "low_visibility"
SNOW_ON_PASS = "snow_on_pass"
NON_INTERSTATE = "non_interstate"
LOW_VISIBILITY_M = 1609.344  # under one mile
SNOW_CONDITIONS = frozenset({"snow_light", "snow", "snow_heavy"})
SNOW_ON_PASS_REACH_MI = 3.0  # miles each side of the high point that the advisory covers
FREEZING_F = Decimal("32.0")
GUST_ADVISORY_MPH = 50
LIGHT_LOAD_LB = 30_000  # the same line the load rules use


def ice_possible(temp_c: Decimal | None, precip_mm: Decimal, freezing_precip: bool) -> bool:
    """Rain or showers at 32.0 F or colder (the limit included), or a freezing rain or drizzle code."""
    if freezing_precip:
        return True
    return temp_c is not None and precip_mm > 0 and c_to_f(temp_c) <= FREEZING_F


def high_gusts(gust_mph: int | None) -> bool:
    return gust_mph is not None and gust_mph >= GUST_ADVISORY_MPH


def low_visibility(visibility_m: Decimal | None) -> bool:
    """Visibility under one mile (the scoring rules only know wind, rain and snowfall rates)."""
    return visibility_m is not None and visibility_m < Decimal(str(LOW_VISIBILITY_M))


def snow_on_pass(on_high_point: bool, snow_cm: Decimal, condition: str | None) -> bool:
    """Snow (or a snow sky) at a pass or summit: chains and closures are likely to matter there."""
    return on_high_point and (snow_cm > 0 or condition in SNOW_CONDITIONS)


def stretches(checkpoints: Sequence[Checkpoint]) -> list[tuple[float, float]]:
    """The road each checkpoint stands for: midpoint to the previous one, midpoint to the next one."""
    miles = [cp.point.mile for cp in checkpoints]
    last = len(miles) - 1
    out = []
    for i, mile in enumerate(miles):
        start = 0.0 if i == 0 else (miles[i - 1] + mile) / 2
        end = miles[last] if i == last else (mile + miles[i + 1]) / 2
        out.append((start, end))
    return out


def advisory_runs(checkpoints: Sequence[Checkpoint], code: str) -> list[list[int]]:
    """Indexes (into ``checkpoints``) of each run of consecutive checkpoints flagged with ``code``."""
    runs: list[list[int]] = []
    for i, cp in enumerate(checkpoints):
        if code in cp.weather.advisories:
            if runs and runs[-1][-1] == i - 1:
                runs[-1].append(i)
            else:
                runs.append([i])
    return runs
