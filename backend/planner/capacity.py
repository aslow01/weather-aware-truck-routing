"""How many plans may be built at once, process-wide.

A plan is built by a thread of its own (plus a small pool of lookups), and a stream holds a server thread
for as long as it is read. Without a limit a burst of requests, or a script that opens streams and walks
away, would grow threads and upstream calls without end on a small free-tier host. Each build takes one
`Slot` before it starts; when none is free the request is refused at once (`Busy`, 503, `Retry-After`).
"""

from __future__ import annotations

import threading

from django.conf import settings

from .errors import Busy

_lock = threading.Lock()
_used = 0


class Slot:
    """One place in the limit. `release` is idempotent: it can be called from every path that might end it."""

    def __init__(self) -> None:
        self.cancelled = threading.Event()  # set when nobody waits for the plan any more
        self.started = False  # a builder thread owns the slot and will release it
        self._released = False

    def release(self) -> None:
        global _used
        with _lock:
            if self._released:
                return
            self._released = True
            _used -= 1

    def close(self) -> None:
        """The response is over (the reader finished or left). A builder, if there is one, stops at its next
        stage; a slot whose builder never started is given back here, because nobody else will."""
        self.cancelled.set()
        if not self.started:
            self.release()


def acquire() -> Slot:
    """A slot, or `Busy` when `WTR_STREAM_MAX_CONCURRENT` builds are already running."""
    global _used
    with _lock:
        if _used >= settings.WTR_STREAM_MAX_CONCURRENT:
            raise Busy()
        _used += 1
    return Slot()


def in_use() -> int:
    with _lock:
        return _used
