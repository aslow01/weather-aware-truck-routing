"""`GET /api/plan/stream`: the plan as newline-delimited JSON, one event per line, sent as soon as it exists.

The plan is built in a thread of its own that puts events on a queue; the response reads the queue. At most
`WTR_STREAM_MAX_CONCURRENT` builders exist at once (`planner.capacity`). When the reader goes away (the
visitor left) the builder is cancelled between stages and its slot is freed; what it had already fetched
stays in the caches, so the next request of the same trip starts further along.
"""

from __future__ import annotations

import json
import logging
import queue
import threading
import zlib
from collections.abc import Callable, Iterator
from typing import Any

from . import capacity
from .capacity import Slot
from .errors import ApiError, Cancelled

logger = logging.getLogger(__name__)

CONTENT_TYPE = "application/x-ndjson; charset=utf-8"
GRACE_S = 5.0  # how long after the deadline the reader still waits for a builder that has not said a word


def encode(event: dict[str, Any]) -> bytes:
    return json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n"


def error_event(error: ApiError) -> dict[str, Any]:
    """`{"type": "error", "status": 502, "error": {...}}`: the shape of the other endpoints plus the status
    that a plain response would have carried."""
    return {"type": "error", "status": error.status, **error.to_json()}


def events(
    build: Callable[[Callable[[dict[str, Any]], None]], dict[str, Any]], wait_s: float, slot: Slot
) -> Iterator[dict[str, Any]]:
    """Run `build(emit)` in a thread and yield what it emits, then its plan and `done` (or one `error`).

    `slot` is the place in the process-wide limit that the caller took (`capacity.acquire`). The builder
    gives it back as soon as it ends, before its last event is sent. When the reader goes away (this
    generator is closed) the builder is told: its next `emit` raises `Cancelled`, so it stops between stages
    instead of finishing a plan nobody will read.
    """
    inbox: queue.Queue[dict[str, Any]] = queue.Queue()

    def emit(event: dict[str, Any]) -> None:
        if slot.cancelled.is_set():
            raise Cancelled()
        inbox.put(event)

    def work() -> None:
        final: list[dict[str, Any]] = []
        outcome = "done"
        try:
            body = build(emit)
            final = [{"type": "plan", "plan": body}, {"type": "done"}]
        except Cancelled:
            outcome = "cancelled"
        except ApiError as error:
            outcome = "error"
            final = [error_event(error)]
        except Exception as error:
            outcome = "failed"
            # Never the query string: it holds the places the visitor typed.
            logger.error("Unhandled %s while streaming a plan", type(error).__name__, exc_info=error)
            final = [error_event(ApiError())]
        finally:
            slot.release()
            logger.info("Plan stream builder ended (%s); build slots in use: %d", outcome, capacity.in_use())
        for event in final:
            inbox.put(event)

    slot.started = True
    try:
        threading.Thread(target=work, name="plan-stream", daemon=True).start()
    except BaseException:
        slot.release()
        raise
    try:
        while True:
            try:
                event = inbox.get(timeout=wait_s + GRACE_S)
            except queue.Empty:
                yield error_event(ApiError())
                return
            yield event
            if event["type"] in ("done", "error"):
                return
    finally:
        slot.cancelled.set()  # the reader is gone (or done): a builder still running stops at its next stage


def lines(source: Iterator[dict[str, Any]], gzip_it: bool) -> Iterator[bytes]:
    """The events as bytes. Gzip is done here, one flushed block per event: the stock middleware keeps its
    output until a buffer fills, which would hold the first events back until the end."""
    try:
        if not gzip_it:
            for event in source:
                yield encode(event)
            return
        packer = zlib.compressobj(6, zlib.DEFLATED, 31)
        for event in source:
            block = packer.compress(encode(event)) + packer.flush(zlib.Z_SYNC_FLUSH)
            yield block
        yield packer.flush(zlib.Z_FINISH)
    finally:
        close = getattr(source, "close", None)
        if close is not None:
            close()  # a reader that left closes the events generator now, not whenever it is collected
