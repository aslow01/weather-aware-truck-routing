"""A resource that is given back only when its owner is done *and* everything it started has ended.

A build returns its plan at once, but a lookup it started (the pass names, say) may still be running in a
pool thread. The place in the process-wide limits (`planner.capacity`, `planner.services.flight`) must not
be freed while that thread is still doing network work, or a script that opens and drops requests could
pile up more threads and upstream calls than the limits say. `Holds` counts those lookups.
"""

from __future__ import annotations

import threading
from collections.abc import Callable


class Holds:
    """`on_free` runs once, when `close()` was called and every `hold()` was released."""

    def __init__(self, on_free: Callable[[], None]) -> None:
        self._on_free = on_free
        self._lock = threading.Lock()
        self._count = 0
        self._closed = False
        self._freed = False

    def hold(self) -> Callable[[], None]:
        """Take one hold; the returned function gives it back (calling it twice counts once)."""
        with self._lock:
            self._count += 1
        released = False

        def release() -> None:
            nonlocal released
            with self._lock:
                if released:
                    return
                released = True
                self._count -= 1
            self._maybe_free()

        return release

    def close(self) -> None:
        """The owner is done. Idempotent."""
        with self._lock:
            self._closed = True
        self._maybe_free()

    def _maybe_free(self) -> None:
        with self._lock:
            if self._freed or not self._closed or self._count > 0:
                return
            self._freed = True
        self._on_free()
