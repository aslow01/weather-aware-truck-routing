"""The example trips of the page (`/api/config`) and the defaults the page sends with them.

The keep-warm call (`services/prewarm.py`) plans exactly these trips, so a click on an example finds its
plan already made: same places, same zone, same load, same checkpoint spacing.
"""

from __future__ import annotations

EXAMPLES = (
    {
        "label": "Denver → Salt Lake City",
        "origin": "Denver, CO",
        "destination": "Salt Lake City, UT",
        "tz": "America/Denver",
        "scenario": "live",
    },
    {
        "label": "Chicago → Minneapolis",
        "origin": "Chicago, IL",
        "destination": "Minneapolis, MN",
        "tz": "America/Chicago",
        "scenario": "live",
    },
    {
        "label": "Demo storm: Denver → Salt Lake City",
        "origin": "Denver, CO",
        "destination": "Salt Lake City, UT",
        "tz": "America/Denver",
        "scenario": "demo",
    },
)
DEFAULT_WEIGHT_LB = 35000  # what the load field starts with
