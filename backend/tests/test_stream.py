"""`GET /api/plan/stream`: ordered NDJSON events that end in the very plan `/api/plan` returns."""

from __future__ import annotations

import json
import zlib

import pytest

from planner import capacity, streaming
from planner.errors import ApiError, UpstreamError

from .test_api import QUERY, get
from .test_plan_realism import terrain  # noqa: F401  (a world with elevation, a pass and its name)

STREAM = "/api/plan/stream"


def read(response) -> list[dict]:
    assert response.status_code == 200
    body = b"".join(response.streaming_content)
    if response.headers.get("Content-Encoding") == "gzip":
        body = zlib.decompress(body, 31)
    return [json.loads(line) for line in body.decode("utf-8").splitlines()]


def stable(plan: dict) -> dict:
    """A plan without what differs between two builds of the same trip (their own timings)."""
    meta = {k: v for k, v in plan["meta"].items() if k != "timings_ms"}
    return {**plan, "meta": meta}


def test_the_events_come_in_order_and_end_with_the_plan(client, world):
    events = read(get(client, STREAM))
    kinds = [e["type"] for e in events]
    assert kinds[-2:] == ["plan", "done"]
    stages = [e["stage"] for e in events if e["type"] == "stage"]
    assert stages == ["geocode", "routing", "elevation", "weather", "alerts", "ranking"]
    first = {kind: kinds.index(kind) for kind in ("places", "preview", "routes", "route_weather", "alerts")}
    assert first["places"] < first["preview"] < first["routes"] < first["route_weather"] < first["alerts"]
    assert kinds.index("plan") > first["alerts"]


def test_places_routes_and_weather_carry_what_the_page_draws_with(client, world):
    events = read(get(client, STREAM))
    plan = next(e for e in events if e["type"] == "plan")["plan"]
    places = next(e for e in events if e["type"] == "places")
    assert (
        places["origin"] == plan["request"]["origin"]
        and places["destination"] == plan["request"]["destination"]
    )
    routes = next(e for e in events if e["type"] == "routes")
    assert routes["request"] == plan["request"]
    for early, final in zip(routes["routes"], plan["routes"], strict=True):
        assert {"id", "name", "geometry", "distance_mi", "duration_s", "stops", "states"} <= set(early)
        assert "checkpoints" not in early and "rank" not in early
        assert {k: final[k] for k in early} == early  # nothing said early is taken back
    preview = next(e for e in events if e["type"] == "preview")["route"]
    assert preview["geometry"] == plan["routes"][0]["geometry"] or preview["geometry"]
    weather = [e for e in events if e["type"] == "route_weather"]
    assert [w["route_id"] for w in weather] == [r["id"] for r in plan["routes"]]
    for w, final in zip(weather, plan["routes"], strict=True):
        assert w["summary"] == final["summary"] and w["score_breakdown"] == final["score_breakdown"]
        assert len(w["checkpoints"]) == len(final["checkpoints"])
        assert [c["level"] for c in w["checkpoints"]] == [c["level"] for c in final["checkpoints"]]
    alerts = next(e for e in events if e["type"] == "alerts")
    assert [a["route_id"] for a in alerts["routes"]] == [r["id"] for r in plan["routes"]]
    assert alerts["nws"] == plan["meta"]["nws"]


def test_the_final_plan_is_the_one_the_plain_endpoint_returns(client, world):
    streamed = next(e for e in read(get(client, STREAM)) if e["type"] == "plan")["plan"]
    plain = get(client).json()  # a cache hit: the plan the stream wrote
    assert stable(streamed) == stable(plain)


def test_the_plain_endpoint_and_the_stream_agree_without_a_shared_cache(client, world, settings):
    plain = get(client).json()
    from django.core.cache import caches

    caches["default"].clear()
    streamed = next(e for e in read(get(client, STREAM)) if e["type"] == "plan")["plan"]
    for key in ("generated_at", "fetched_at"):
        plain["meta"].pop(key, None)
        streamed["meta"].pop(key, None)
    assert stable(streamed) == stable(plain)


def test_a_cached_plan_is_one_event_and_done(client, world):
    get(client)
    kinds = [e["type"] for e in read(get(client, STREAM))]
    assert kinds == ["plan", "done"]


def test_the_elevation_event_lists_the_profile_of_every_route(client, terrain):  # noqa: F811
    events = read(get(client, STREAM))
    plan = next(e for e in events if e["type"] == "plan")["plan"]
    elevation = next(e for e in events if e["type"] == "elevation")
    assert elevation["status"] == plan["meta"]["elevation"]
    assert [r["elevation_profile"] for r in elevation["routes"]] == [
        r["elevation_profile"] for r in plan["routes"]
    ]


def test_a_bad_request_answers_with_the_usual_error_before_any_event(client, world):
    response = get(client, STREAM, weight_lb="heavy")
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "validation_error"
    assert response["Content-Type"].startswith("application/json")


def test_a_failure_while_building_is_an_error_event(client, world):
    world.weather.spot_series = lambda spots, deadline: (_ for _ in ()).throw(UpstreamError("weather"))
    events = read(get(client, STREAM))
    assert events[-1]["type"] == "error"
    assert events[-1]["status"] == 502 and events[-1]["error"]["code"] == "upstream_error"
    assert "plan" not in [e["type"] for e in events]
    assert [e["type"] for e in events].count("done") == 0


def test_a_missing_place_is_an_error_event_after_the_geocode_stage(client, world):
    events = read(get(client, STREAM, origin="Nowhereville, ZZ"))
    assert [e["type"] for e in events] == ["stage", "error"]
    assert events[-1]["status"] == 422 and events[-1]["error"]["code"] == "location_not_found"


def test_the_headers_let_every_event_through(client, world):
    response = get(client, STREAM)
    assert response["Content-Type"] == "application/x-ndjson; charset=utf-8"
    assert response["Cache-Control"] == "no-store"
    assert response["X-Accel-Buffering"] == "no"
    assert "Content-Security-Policy" in response.headers
    read(response)


def test_gzip_flushes_each_event_so_the_first_arrives_before_the_last(client, world):
    response = client.get(STREAM, QUERY, headers={"Accept-Encoding": "gzip"})
    assert response["Content-Encoding"] == "gzip"
    unpacker = zlib.decompressobj(31)
    seen = [unpacker.decompress(block) for block in response.streaming_content]
    assert json.loads(seen[0]) == {"type": "stage", "stage": "geocode"}  # the first event, by itself
    assert len([chunk for chunk in seen if chunk]) >= 8  # and the rest one by one, not all at the end


def test_head_runs_nothing(client, world):
    response = client.head(STREAM, QUERY)
    assert response.status_code == 200 and world.router.calls == []


def test_the_stream_is_get_only(client, world):
    assert client.post(STREAM, QUERY).status_code == 405


def test_events_gives_up_on_a_builder_that_says_nothing(monkeypatch):
    monkeypatch.setattr(streaming, "GRACE_S", 0.0)
    import threading

    release = threading.Event()

    def stuck(emit):
        release.wait(5)
        return {}

    got = list(streaming.events(stuck, 0.05, capacity.acquire()))
    release.set()
    assert got[-1]["type"] == "error" and got[-1]["error"]["code"] == "internal_error"


def test_an_unexpected_exception_is_a_generic_error_event():
    def broken(emit):
        raise RuntimeError("boom")

    got = list(streaming.events(broken, 1.0, capacity.acquire()))
    assert [e["type"] for e in got] == ["error"] and got[0]["status"] == ApiError().status


@pytest.mark.parametrize("gzip_it", [False, True])
def test_lines_round_trip(gzip_it):
    source = iter([{"type": "a", "x": "ñ"}, {"type": "done"}])
    raw = b"".join(streaming.lines(source, gzip_it))
    text = zlib.decompress(raw, 31) if gzip_it else raw
    assert [json.loads(line) for line in text.decode().splitlines()] == [
        {"type": "a", "x": "ñ"},
        {"type": "done"},
    ]


# --- the cap on concurrent builders and the cancellation of a builder nobody reads any more ---------------


def wait_until(check, seconds: float = 3.0) -> bool:
    import time

    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if check():
            return True
        time.sleep(0.01)
    return check()


@pytest.fixture
def one_slot(settings):
    from planner import capacity

    settings.WTR_STREAM_MAX_CONCURRENT = 1
    assert capacity.in_use() == 0
    yield capacity
    assert wait_until(lambda: capacity.in_use() == 0), "a slot leaked"


def test_a_full_stream_answers_503_busy_with_retry_after(client, world, one_slot):
    held = one_slot.acquire()
    response = get(client, STREAM)
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "busy"
    assert response["Retry-After"].isdigit() and response["Cache-Control"] == "no-store"
    assert world.router.calls == []  # nothing was started
    held.release()
    assert len(read(get(client, STREAM))) > 2  # and it works again once the slot is back


def test_the_plain_plan_endpoint_honours_the_same_cap(client, world, one_slot):
    held = one_slot.acquire()
    response = get(client)
    assert response.status_code == 503 and response.json()["error"]["code"] == "busy"
    assert response["Retry-After"].isdigit()
    held.release()
    assert get(client).status_code == 200
    assert one_slot.in_use() == 0


def test_a_failed_plain_plan_gives_the_slot_back(client, world, one_slot):
    world.weather.spot_series = lambda spots, deadline: (_ for _ in ()).throw(UpstreamError("weather"))
    assert get(client).status_code == 502
    assert one_slot.in_use() == 0


def test_the_slot_is_free_after_a_normal_end_and_after_an_error(client, world, one_slot):
    read(get(client, STREAM))
    assert one_slot.in_use() == 0  # free by the time the last event reaches the reader
    from django.core.cache import caches

    caches["default"].clear()
    world.weather.spot_series = lambda spots, deadline: (_ for _ in ()).throw(UpstreamError("weather"))
    assert read(get(client, STREAM))[-1]["type"] == "error"
    assert one_slot.in_use() == 0


def test_a_head_request_takes_no_slot(client, world, one_slot):
    held = one_slot.acquire()
    assert client.head(STREAM, QUERY).status_code == 200  # it runs nothing, so a full server still answers it
    assert one_slot.in_use() == 1
    held.release()


def test_closing_the_reader_early_stops_the_builder_and_frees_the_slot(one_slot):
    import threading

    stopped = threading.Event()
    reached = []

    def build(emit):
        try:
            emit({"type": "stage", "stage": "geocode"})
            for step in range(200):  # a builder with a long way to go
                emit({"type": "stage", "stage": f"s{step}"})
                reached.append(step)
                threading.Event().wait(0.01)
            return {}
        finally:
            stopped.set()

    source = streaming.events(build, 5.0, one_slot.acquire())
    assert next(source)["type"] == "stage"
    source.close()  # the visitor left
    assert stopped.wait(3), "the builder kept going"
    assert len(reached) < 200
    assert wait_until(lambda: one_slot.in_use() == 0)


def test_closing_the_lines_generator_closes_the_events_generator(one_slot):
    import threading

    stopped = threading.Event()

    def build(emit):
        try:
            while True:
                emit({"type": "stage", "stage": "x"})
                threading.Event().wait(0.01)
        finally:
            stopped.set()

    pieces = streaming.lines(streaming.events(build, 5.0, one_slot.acquire()), False)
    next(pieces)
    pieces.close()  # what the WSGI server does when the connection drops
    assert stopped.wait(3)
    assert wait_until(lambda: one_slot.in_use() == 0)


def test_a_slot_whose_generator_never_ran_is_given_back_by_its_close(one_slot):
    slot = one_slot.acquire()
    source = streaming.events(lambda emit: {}, 1.0, slot)  # never iterated
    assert one_slot.in_use() == 1
    slot.close()
    assert one_slot.in_use() == 0
    del source


def test_a_cancelled_plan_stops_before_the_later_stages(world):
    from planner.clients.base import Deadline
    from planner.errors import Cancelled
    from planner.services import plan as plan_service
    from planner.validation import parse_trip_request

    from .test_api import QUERY as query

    clients = world_clients(world)
    trip = parse_trip_request(query, clients.clock.now(), "plan")
    seen: list[str] = []

    def emit(event):
        seen.append(event["type"])
        if event["type"] == "routes":
            raise Cancelled()

    with pytest.raises(Cancelled):
        plan_service.build_plan(trip, clients, Deadline(clients.clock, 50), emit)
    assert "elevation" not in seen and "route_weather" not in seen
    assert world.weather.spot_calls == []  # no forecast was asked for after the cancel


def world_clients(world):
    from planner.clients import factory

    return factory.build_clients("live")
