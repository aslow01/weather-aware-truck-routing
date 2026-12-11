"""One build per trip, and a ceiling on how many run at once.

A plan costs a few dozen calls to other services, and the server is a single small process. Two things keep
a burst of requests from turning into a burst of calls:

* **Single flight.** While a trip is being built, a second request for the very same trip does not start a
  second build: it hears the events of the first one (the ones that already happened, then the new ones) and
  returns the same plan. A page that falls back to the plain endpoint after a broken stream lands here too.
* **A ceiling.** Only `WTR_MAX_PLAN_BUILDS` different trips are built at the same time; one more is answered
  with `busy` (503, `Retry-After`) instead of queueing threads without end.
* **Cancel only a build nobody waits for.** The stream that leads a build stops it (`Cancelled`) when its
  reader leaves, but only while no other request has joined the flight. Once one has, the leader's reader
  just stops receiving events and the build goes on for the others (and fills the cache).

Both limits are about builds. How many requests are open at all (each holds a server thread, followers
included) is `planner.capacity`.

A build counts against the ceiling until its last lookup has ended, not only until it returns: the build
asks for a `hold_build()` for every lookup it starts, and the ceiling is given back when the build is over
and all of them are released.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from typing import Any

from django.conf import settings

from ..errors import Busy, Cancelled
from ..holds import Holds

Emit = Callable[[dict[str, Any]], None]


class _Flight:
    def __init__(self) -> None:
        self.cond = threading.Condition()
        self.events: list[dict[str, Any]] = []
        self.finished = False
        self.body: dict[str, Any] | None = None
        self.error: BaseException | None = None
        self.followers = 0  # requests waiting on this build; changed under the module lock

    def publish(self, event: dict[str, Any]) -> None:
        with self.cond:
            self.events.append(event)
            self.cond.notify_all()

    def finish(self, body: dict[str, Any] | None, error: BaseException | None) -> None:
        with self.cond:
            self.body, self.error, self.finished = body, error, True
            self.cond.notify_all()


_lock = threading.Lock()
_flights: dict[str, _Flight] = {}
_building = 0  # builds running now (leaders only: a follower costs nothing)
_current = threading.local()  # (key, flight, holds) of the build this thread leads


def _give_back_build() -> None:
    global _building
    with _lock:
        _building -= 1


def hold_build() -> Callable[[], None]:
    """Keep the build of this thread counted against the ceiling until the returned function is called
    (for a lookup that outlives the plan). Outside a build it does nothing."""
    state = getattr(_current, "state", None)
    return state[2].hold() if state is not None else (lambda: None)


def leader_cancelled(reader_gone: threading.Event) -> bool:
    """Should the build of this thread stop? Yes when its reader left (`reader_gone` is set) and nobody else
    waits for the plan; the flight leaves the registry then, as in `tee`, so no one joins a dying build."""
    state = getattr(_current, "state", None)
    if state is None or not reader_gone.is_set():
        return False
    key, flight, _ = state
    return _abandon(key, flight)


def _abandon(key: str, flight: _Flight) -> bool:
    with _lock:
        if flight.followers != 0:
            return False
        if _flights.get(key) is flight:
            del _flights[key]
        return True


def active() -> int:
    with _lock:
        return _building


def run(
    key: str, emit: Emit | None, build: Callable[[Emit | None], dict[str, Any]], wait_s: float
) -> dict[str, Any]:
    """Build the trip `key` with `build(emit)`, or join the build of it that is already running.

    The build writes the plan to the cache itself before it returns, so a request that arrives right after
    the flight ends finds it there.
    """
    with _lock:
        flight = _flights.get(key)
        leader = flight is None
        if flight is None:
            flight = _flights[key] = _Flight()
        else:
            flight.followers += 1
    if leader:
        return _lead(key, flight, emit, build)
    return _follow(flight, emit, wait_s)


def _lead(
    key: str, flight: _Flight, emit: Emit | None, build: Callable[[Emit | None], dict[str, Any]]
) -> dict[str, Any]:
    global _building
    holds: Holds | None = None
    try:
        with _lock:
            if _building >= max(1, settings.WTR_MAX_PLAN_BUILDS):
                raise Busy()
            _building += 1
            holds = Holds(_give_back_build)
        _current.state = (key, flight, holds)

        reader_gone = False

        def tee(event: dict[str, Any]) -> None:
            nonlocal reader_gone
            flight.publish(event)
            if emit is None or reader_gone:
                return
            try:
                emit(event)
            except Cancelled:
                # Nobody else waits: leave the registry first, so no one joins a build that is about to
                # stop, then stop it.
                if _abandon(key, flight):
                    raise
                reader_gone = True  # others wait for this plan: it goes on, this reader gets nothing more

        body = build(tee if emit is not None else None)
    except BaseException as error:
        flight.finish(None, error)
        raise
    else:
        flight.finish(body, None)
        return body
    finally:
        _current.state = None
        with _lock:
            if _flights.get(key) is flight:
                del _flights[key]
        if holds is not None:
            holds.close()  # the ceiling is given back now, or when the last lookup of the build ends


def _follow(flight: _Flight, emit: Emit | None, wait_s: float) -> dict[str, Any]:
    try:
        return _wait_for(flight, emit, wait_s)
    finally:
        with _lock:
            flight.followers -= 1


def _wait_for(flight: _Flight, emit: Emit | None, wait_s: float) -> dict[str, Any]:
    end = time.monotonic() + max(1.0, wait_s)
    sent = 0
    while True:
        with flight.cond:
            flight.cond.wait_for(
                lambda sent=sent: sent < len(flight.events) or flight.finished,
                timeout=max(0.0, end - time.monotonic()),
            )
            news = flight.events[sent:]
            finished = flight.finished
        sent += len(news)
        if emit is not None:
            for event in news:
                emit(event)
        if finished and not news:
            break
        if not finished and not news and time.monotonic() >= end:
            raise Busy()
    if flight.error is not None:
        raise flight.error
    assert flight.body is not None
    return flight.body
