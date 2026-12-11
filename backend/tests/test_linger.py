"""A build's places in the limits (capacity slot, build ceiling) are freed only when its last lookup ended."""

from __future__ import annotations

import threading

import pytest

from planner import capacity
from planner.clients import factory
from planner.clients.base import Deadline
from planner.errors import ApiError, Cancelled
from planner.services import flight
from planner.services import plan as plan_service
from planner.validation import parse_trip_request

from .test_api import QUERY, get
from .test_stream import wait_until


@pytest.fixture
def one_slot(settings):
    settings.WTR_STREAM_MAX_CONCURRENT = 1
    assert capacity.in_use() == 0
    yield capacity
    assert wait_until(lambda: capacity.in_use() == 0 and flight.active() == 0), "a slot leaked"


def lingering(monkeypatch, *, extra: int = 0, then=None):
    """Make every build start one lookup that outlives the plan (and `extra` queued behind it)."""
    gate = threading.Event()
    started = threading.Event()
    futures: list = []
    real = plan_service._compute_plan

    def blocker():
        started.set()
        gate.wait(10)

    def compute(trip, clients, deadline, events, pool, started_at):
        futures.append(pool.submit(blocker))
        started.wait(5)
        futures.extend(pool.submit(blocker) for _ in range(extra))
        if then is not None:
            then(pool)
        return real(trip, clients, deadline, events, pool, started_at)

    monkeypatch.setattr(plan_service, "_compute_plan", compute)
    return gate, futures


def test_the_slot_and_the_ceiling_stay_taken_while_a_lookup_runs(client, world, one_slot, monkeypatch):
    gate, futures = lingering(monkeypatch)
    response = get(client)
    assert response.status_code == 200  # the answer did not wait for the lookup
    assert not futures[0].done()
    assert one_slot.in_use() == 1 and flight.active() == 1
    # a second request finds the server full, though the first one has answered
    assert get(client).status_code == 503
    gate.set()
    assert wait_until(lambda: one_slot.in_use() == 0 and flight.active() == 0)
    assert futures[0].done()


def test_the_stream_slot_is_held_by_a_lookup_that_outlives_the_plan(client, world, one_slot, monkeypatch):
    gate, futures = lingering(monkeypatch)
    response = get(client, "/api/plan/stream")
    assert b'"type":"done"' in b"".join(response.streaming_content)
    assert one_slot.in_use() == 1 and flight.active() == 1  # the plan was sent, the lookup still runs
    gate.set()
    assert wait_until(lambda: one_slot.in_use() == 0)


def test_a_failed_build_drops_the_queued_lookups_and_frees_after_the_running_ones(
    world, one_slot, monkeypatch
):
    clients = factory.build_clients("live")
    trip = parse_trip_request(QUERY, clients.clock.now(), "plan")
    workers = plan_service.PLAN_POOL_WORKERS
    gate = threading.Event()
    futures: list = []
    monkeypatch.setattr(plan_service, "_compute_plan", _failing(gate, futures, workers))
    slot = capacity.acquire()
    with pytest.raises(ApiError):
        plan_service.build_plan(trip, clients, Deadline(clients.clock, 50), slot=slot)
    slot.release()  # the request is over
    queued = futures[workers:]
    assert queued and all(f.cancelled() for f in queued)  # never started
    assert one_slot.in_use() == 1  # the running ones still hold it
    gate.set()
    assert wait_until(lambda: one_slot.in_use() == 0 and flight.active() == 0)


def _failing(gate, futures, workers):
    def compute(trip, clients, deadline, events, pool, started_at):
        futures.extend(
            pool.submit(gate.wait, 10) for _ in range(workers + 2)
        )  # more than the pool runs at once
        assert wait_until(lambda: sum(f.running() for f in futures) == workers)
        raise ApiError()

    return compute


def test_a_cancelled_build_starts_no_more_lookups(world, one_slot, monkeypatch):
    clients = factory.build_clients("live")
    trip = parse_trip_request(QUERY, clients.clock.now(), "plan")
    slot = capacity.acquire()
    slot.cancelled.set()  # the reader left
    seen: list[str] = []

    def emit(event):
        seen.append(event["type"])

    with pytest.raises(Cancelled):
        plan_service.build_plan(trip, clients, Deadline(clients.clock, 50), emit, slot=slot)
    slot.release()
    assert "route_weather" not in seen
    assert world.weather.spot_calls == []
    assert wait_until(lambda: one_slot.in_use() == 0 and flight.active() == 0)


def test_a_cancelled_reader_does_not_stop_a_build_others_wait_for(world, one_slot, monkeypatch):
    """With a follower on the flight the leader's reader may leave, but the plan is still built."""
    clients = factory.build_clients("live")
    trip = parse_trip_request(QUERY, clients.clock.now(), "plan")
    slot = capacity.acquire()
    slot.cancelled.set()
    real = plan_service._compute_plan

    def compute(trip, clients, deadline, events, pool, started_at):
        with flight._lock:
            for f in flight._flights.values():
                f.followers += 1  # somebody joined
        try:
            return real(trip, clients, deadline, events, pool, started_at)
        finally:
            with flight._lock:
                for f in flight._flights.values():
                    f.followers -= 1

    monkeypatch.setattr(plan_service, "_compute_plan", compute)
    body = plan_service.build_plan(trip, clients, Deadline(clients.clock, 50), slot=slot)
    slot.release()
    assert body["routes"]
