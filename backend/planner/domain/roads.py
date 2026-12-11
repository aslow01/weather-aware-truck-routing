"""Road names from router steps: which numbered roads a route mostly follows.

A route called "Route A" tells a dispatcher nothing; "I-25 · I-80" does. Names come from the road
references of the steps (OSM `ref`), weighted by the miles driven on each, not from the router's own summary
(which lists the names of the first and longest streets).
"""

from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass

from .models import RoadStep
from .units import METERS_PER_MILE

MAX_NAMES = 3
MAX_NAMES_WITH_SIDE_ROADS = 4
MIN_RUN_MI = 20.0  # a numbered road that is not an Interstate and carries the truck this far is worth saying
MAX_GAP_MI = 2.0  # ramps and unnumbered streets this short do not break a run of the same road
MIN_SHARE = 0.08  # a road shorter than 8% of the trip is not part of its name
COVERAGE = 0.80  # stop adding roads once the named ones cover this fraction of the trip

_REF = re.compile(r"^([A-Za-z]{1,3})[ -]?(\d{1,4}[A-Za-z]?)$")
_STATES = frozenset(
    "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC "
    "ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY "
    "ON QC BC AB MB SK NS NB NL PE YT NT NU".split()
)
_FEDERAL = frozenset({"I", "US", "SR", "SH"})  # Interstate, US, "State Route", "State Highway"


def normalize_ref(raw: str) -> str:
    """The first reference of an OSM `ref` ("US 6; US 191" -> "US 6"), Interstates written "I-80"."""
    first = raw.split(";")[0].strip()
    match = _REF.match(first)
    if not match:
        return first
    prefix, number = match.group(1).upper(), match.group(2).upper()
    return f"I-{number}" if prefix == "I" else f"{prefix} {number}"


def is_numbered(ref: str) -> bool:
    """Interstate, US or state/provincial route; a county road ("CR 70") or a forest road is not."""
    match = _REF.match(ref.replace("I-", "I "))
    if not match:
        return False
    return match.group(1).upper() in _FEDERAL or match.group(1).upper() in _STATES


def _label(step: RoadStep) -> str:
    ref = normalize_ref(step.ref)
    return ref if ref else ""


@dataclass(frozen=True)
class Run:
    """A stretch of one road: `ref` from mile `from_mi` to `to_mi` of the route."""

    ref: str
    from_mi: float
    to_mi: float

    @property
    def miles(self) -> float:
        return self.to_mi - self.from_mi


def is_interstate(ref: str) -> bool:
    return ref.startswith("I-")


def side_road_runs(steps: tuple[RoadStep, ...], total_mi: float) -> list[Run]:
    """Runs of 20 miles or more on one numbered road that is not an Interstate, in route order.

    A truck dispatcher wants to know when "the Interstate route" leaves the Interstate for a US or state
    highway (often two lanes). Miles are the steps' distances scaled to the route's length, so they agree
    with the mile markers of the page. A run goes on across short gaps (ramps, unnamed connectors).
    """
    driven = sum(s.distance_m for s in steps)
    if driven <= 0 or total_mi <= 0:
        return []
    scale = total_mi / driven
    runs: list[Run] = []
    here = 0.0
    current: Run | None = None
    for step in steps:
        label = _label(step)
        start, end = here * scale, (here + step.distance_m) * scale
        here += step.distance_m
        if not (label and is_numbered(label) and not is_interstate(label)):
            continue
        if current is not None and current.ref == label and start - current.to_mi <= MAX_GAP_MI:
            current = Run(label, current.from_mi, end)
        else:
            if current is not None:
                runs.append(current)
            current = Run(label, start, end)
    if current is not None:
        runs.append(current)
    return [run for run in runs if run.miles >= MIN_RUN_MI]


def numbered_share(steps: tuple[RoadStep, ...]) -> float | None:
    """Fraction of the miles on numbered highways; None when there are no steps (nothing to judge)."""
    total = sum(s.distance_m for s in steps)
    if total <= 0:
        return None
    numbered = sum(s.distance_m for s in steps if is_numbered(_label(s)))
    return numbered / total


def main_roads(steps: tuple[RoadStep, ...]) -> tuple[str, ...]:
    """Up to three roads that carry most of the trip, in the order the route meets them.

    Numbered roads win; street names are used only when the route has no numbered road at all. A US or
    state highway that carries the truck for 20 miles or more is named too (a fourth name at most), even
    when it is a small part of a long Interstate trip: "I-25 · US 287 · I-80" is a different trip from
    "I-25 · I-80" for a driver who is not allowed on two-lane roads.
    """
    total = sum(s.distance_m for s in steps)
    if total <= 0:
        return ()
    meters: dict[str, float] = defaultdict(float)
    first_seen: dict[str, int] = {}
    for position, step in enumerate(steps):
        label = _label(step)
        if not label or not is_numbered(label):
            continue
        meters[label] += step.distance_m
        first_seen.setdefault(label, position)
    if not meters:
        for position, step in enumerate(steps):
            name = step.name.strip()
            if not name:
                continue
            meters[name] += step.distance_m
            first_seen.setdefault(name, position)
    chosen: list[str] = []
    covered = 0.0
    for label, driven in sorted(meters.items(), key=lambda item: (-item[1], first_seen[item[0]])):
        if len(chosen) >= MAX_NAMES or covered >= COVERAGE * total:
            break
        if driven < MIN_SHARE * total:
            break
        chosen.append(label)
        covered += driven
    side = sorted(
        {run.ref: run for run in side_road_runs(steps, total / METERS_PER_MILE)}.items(),
        key=lambda item: -item[1].miles,
    )
    for label, _ in side:
        if label not in chosen and len(chosen) < MAX_NAMES_WITH_SIDE_ROADS:
            chosen.append(label)
    return tuple(sorted(chosen, key=lambda label: first_seen[label]))
