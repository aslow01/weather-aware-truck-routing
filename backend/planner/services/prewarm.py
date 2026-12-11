"""Keep-warm: plan the example trips ahead of time so a click on one is answered from the cache.

Only the example trips of `examples.py` are ever planned here (the call takes no input), and a call is
honored once every five minutes per process: the endpoint is cheap to leave public. A plan is made for the
next full hour and for the one after it (a visitor who clicks just after the hour turns still finds one), with
the defaults the page sends: the load field's start value and the default checkpoint spacing. The upstream
answers (places, routes, elevation, forecast, alerts) stay in their own caches, so the second hour of a
trip costs no network at all.
"""

from __future__ import annotations

import logging
import threading
import time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from django.conf import settings

from ..clients import cache as wtr_cache
from ..clients import factory
from ..clients.base import Deadline
from ..errors import ApiError
from ..examples import DEFAULT_WEIGHT_LB, EXAMPLES
from ..validation import DEFAULT_INTERVAL_MI, parse_trip_request
from . import plan as plan_service

logger = logging.getLogger(__name__)

MIN_GAP_S = 300.0  # one honored call per five minutes
HOURS_AHEAD = (0, 1)  # the next full hour and the one after it

_lock = threading.Lock()
_last_started: float | None = None
_worker: threading.Thread | None = None


def next_full_hour_local(now_utc: datetime, tz: str) -> datetime:
    """The first whole local hour strictly after `now_utc`, as a naive wall-clock time in `tz`."""
    local = now_utc.astimezone(ZoneInfo(tz)).replace(minute=0, second=0, microsecond=0, tzinfo=None)
    return local + timedelta(hours=1)


def claim(now: float | None = None) -> float:
    """0 when this call may run (and is now the last one); otherwise the seconds until the next may."""
    global _last_started
    moment = time.monotonic() if now is None else now
    with _lock:
        if _last_started is not None and moment - _last_started < MIN_GAP_S:
            return MIN_GAP_S - (moment - _last_started)
        _last_started = moment
        return 0.0


def reset() -> None:
    """Forget the last call (tests)."""
    global _last_started, _worker
    with _lock:
        _last_started = None
        _worker = None


def start() -> tuple[str, float]:
    """Begin a warm-up in the background: ("started", 0), or ("recent", seconds until it may run again)."""
    global _worker
    wait = claim()
    if wait > 0:
        return "recent", wait
    _worker = threading.Thread(target=warm, name="prewarm", daemon=True)
    _worker.start()
    return "started", 0.0


def join(timeout: float = 30.0) -> None:
    """Wait for the background warm-up (tests)."""
    worker = _worker
    if worker is not None:
        worker.join(timeout)


def warm() -> list[dict]:
    """Plan every example trip for the hours ahead. A trip that fails is logged and skipped."""
    mode = settings.WTR_MODE
    base = factory.build_clients(mode)
    now = base.clock.now()
    done: list[dict] = []
    for example in EXAMPLES:
        if base.mode == "fixture" and example["scenario"] == "demo":
            continue  # the same rule as /api/config: in fixture mode every forecast is already made up
        clients = factory.for_scenario(base, example["scenario"])
        first = next_full_hour_local(now, example["tz"])
        for ahead in HOURS_AHEAD:
            departure = (first + timedelta(hours=ahead)).strftime("%Y-%m-%dT%H:%M")
            started = time.perf_counter()
            try:
                query = {
                    "origin": example["origin"],
                    "destination": example["destination"],
                    "departure": departure,
                    "tz": example["tz"],
                    "weight_lb": str(DEFAULT_WEIGHT_LB),
                    "interval_mi": str(DEFAULT_INTERVAL_MI),
                    "scenario": example["scenario"],
                }
                trip = parse_trip_request(query, now, "plan")
                deadline = Deadline(clients.clock, settings.WTR_REQUEST_DEADLINE_S)
                plan_service.build_plan(
                    trip, clients, deadline, refresh=True, plan_ttl=wtr_cache.TTL_PLAN_PREWARM_S
                )
                outcome = "ok"
            except ApiError as error:
                outcome = error.code
                logger.warning("prewarm of an example trip failed (%s)", error.code)
            except Exception:
                outcome = "error"
                logger.exception("prewarm of an example trip failed")
            done.append(
                {
                    "label": example["label"],
                    "departure_local": departure,
                    "outcome": outcome,
                    "ms": round((time.perf_counter() - started) * 1000),
                }
            )
    return done
