"""One build per trip, a ceiling on builds, and the `busy` answer."""

from __future__ import annotations

import json
import threading
import zlib

import pytest
from django.test import Client

from planner.errors import ApiError, Busy, Cancelled
from planner.services import flight
from planner.services import plan as plan_service

from .test_api import get


class Gate:
    """Replaces the expensive part of a plan: counts the builds and holds each one until released."""

    def __init__(self, monkeypatch):
        self.calls = 0
        self.entered = threading.Event()
        self.release = threading.Event()
        real = plan_service._compute_plan

        def held(trip, clients, deadline, events, pool, started):
            self.calls += 1
            self.entered.set()
            events.stage("geocode")
            assert self.release.wait(10), "the test never released the build"
            return real(trip, clients, deadline, events, pool, started)

        monkeypatch.setattr(plan_service, "_compute_plan", held)


def in_thread(results: list, **overrides):
    def call():
        results.append(get(Client(), **overrides))

    thread = threading.Thread(target=call)
    thread.start()
    return thread


def test_two_requests_for_one_trip_make_one_build(client, world, monkeypatch):
    gate = Gate(monkeypatch)
    results: list = []
    first = in_thread(results)
    assert gate.entered.wait(5)
    second = in_thread(results)
    second.join(0.3)  # it is waiting on the build, not starting its own
    gate.release.set()
    first.join(10)
    second.join(10)
    assert gate.calls == 1
    assert [r.status_code for r in results] == [200, 200]
    assert results[0].json()["routes"][0]["id"] == results[1].json()["routes"][0]["id"]
    assert flight.active() == 0


def test_a_second_stream_hears_the_events_of_the_build_that_is_running(client, world, monkeypatch):
    gate = Gate(monkeypatch)
    results: list = []

    def stream():
        response = get(Client(), "/api/plan/stream")
        results.append(b"".join(response.streaming_content))

    first = threading.Thread(target=stream)
    first.start()
    assert gate.entered.wait(5)
    second = threading.Thread(target=stream)
    second.start()
    second.join(0.3)  # it is waiting on the build, not starting its own
    gate.release.set()
    first.join(10)
    second.join(10)
    assert gate.calls == 1
    assert len(results) == 2
    for body in results:
        kinds = [json.loads(line)["type"] for line in body.decode().splitlines()]
        assert kinds[0] == "stage" and kinds[-2:] == ["plan", "done"]
    assert results[0].decode().count('"stage"') == results[1].decode().count('"stage"')


def test_a_new_trip_over_the_ceiling_is_busy_with_retry_after(client, world, settings, monkeypatch):
    settings.WTR_MAX_PLAN_BUILDS = 1
    gate = Gate(monkeypatch)
    results: list = []
    first = in_thread(results)
    assert gate.entered.wait(5)
    other = get(client, origin="Chicago, IL", destination="Minneapolis, MN")
    assert other.status_code == 503
    assert other.json()["error"]["code"] == "busy"
    assert other["Retry-After"] == "5"
    assert other["Cache-Control"] == "no-store"
    gate.release.set()
    first.join(10)
    assert results[0].status_code == 200
    assert flight.active() == 0


def test_busy_is_an_error_event_on_the_stream(client, world, settings, monkeypatch):
    settings.WTR_MAX_PLAN_BUILDS = 1
    gate = Gate(monkeypatch)
    results: list = []
    first = in_thread(results)
    assert gate.entered.wait(5)
    response = get(client, "/api/plan/stream", origin="Chicago, IL", destination="Minneapolis, MN")
    body = b"".join(response.streaming_content)
    if response.headers.get("Content-Encoding") == "gzip":
        body = zlib.decompress(body, 31)
    event = json.loads(body.decode().splitlines()[-1])
    assert event["type"] == "error" and event["status"] == 503 and event["error"]["code"] == "busy"
    gate.release.set()
    first.join(10)


def test_a_cached_trip_is_not_counted_against_the_ceiling(client, world, settings):
    get(client)
    settings.WTR_MAX_PLAN_BUILDS = 1
    assert get(client).status_code == 200


def test_the_failure_of_a_build_reaches_the_one_that_waited_and_frees_the_slot():
    entered, release = threading.Event(), threading.Event()
    outcomes: list = []

    def failing(emit):
        entered.set()
        release.wait(5)
        raise ApiError("boom")

    def lead():
        try:
            flight.run("k", None, failing, 5)
        except ApiError as error:
            outcomes.append(error.message)

    def follow():
        try:
            flight.run("k", None, lambda emit: {"never": True}, 5)
        except ApiError as error:
            outcomes.append(error.message)

    leader = threading.Thread(target=lead)
    leader.start()
    assert entered.wait(5)
    follower = threading.Thread(target=follow)
    follower.start()
    follower.join(0.3)
    release.set()
    leader.join(5)
    follower.join(5)
    assert outcomes == ["boom", "boom"]
    assert flight.active() == 0
    assert flight.run("k", None, lambda emit: {"ok": True}, 5) == {"ok": True}  # the key is free again


def _leader_that_loses_its_reader(emitted: list, started: threading.Event, release: threading.Event):
    """A leader whose own reader has left: its `emit` raises `Cancelled`, as the stream's does."""

    def gone(event):
        emitted.append(event)
        raise Cancelled()

    def build(emit):
        started.set()
        assert release.wait(5)
        emit({"type": "stage", "stage": "one"})  # the first event after the reader left
        emit({"type": "stage", "stage": "two"})
        return {"plan": True}

    return gone, build


def test_a_leader_whose_reader_left_stops_when_nobody_else_waits():
    emitted: list = []
    started, release = threading.Event(), threading.Event()
    gone, build = _leader_that_loses_its_reader(emitted, started, release)
    release.set()
    try:
        flight.run("solo", gone, build, 5)
    except Cancelled:
        pass
    else:
        raise AssertionError("the build should have been cancelled")
    assert len(emitted) == 1 and flight.active() == 0
    assert flight.run("solo", None, lambda emit: {"ok": True}, 5) == {"ok": True}  # the key is free


def test_a_leader_whose_reader_left_does_not_cancel_a_build_that_others_joined():
    emitted: list = []
    started, release = threading.Event(), threading.Event()
    gone, build = _leader_that_loses_its_reader(emitted, started, release)
    outcomes: list = []

    def lead():
        outcomes.append(flight.run("shared", gone, build, 5))

    def follow():
        outcomes.append(flight.run("shared", lambda event: None, lambda emit: {"never": True}, 5))

    leader = threading.Thread(target=lead)
    leader.start()
    assert started.wait(5)
    follower = threading.Thread(target=follow)
    follower.start()
    follower.join(0.3)
    release.set()
    leader.join(5)
    follower.join(5)
    assert outcomes == [{"plan": True}, {"plan": True}]  # both got the plan; the build was not cut short
    assert len(emitted) == 1  # the gone reader was told once and then left alone
    assert flight.active() == 0


def test_a_follower_that_left_counts_as_gone_for_the_cancel_rule():
    emitted: list = []
    started, release = threading.Event(), threading.Event()
    gone, build = _leader_that_loses_its_reader(emitted, started, release)
    outcomes: list = []

    def lead():
        try:
            flight.run("brief", gone, build, 5)
        except Cancelled:
            outcomes.append("cancelled")

    leader = threading.Thread(target=lead)
    leader.start()
    assert started.wait(5)
    with pytest.raises(Busy):  # joins, waits a second (the minimum), nothing comes, leaves
        flight.run("brief", None, lambda emit: {}, 0)
    release.set()
    leader.join(5)
    assert outcomes == ["cancelled"]
