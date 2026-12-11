"""The keep-warm call: the example trips planned ahead, so a click on one is answered from the cache."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from planner.services import prewarm

from .test_api import get

# The fake clock stands at 2026-12-10 15:00 UTC: 08:00 in Denver and 09:00 in Chicago.
DENVER_NEXT = "2026-12-10T09:00"
CHICAGO_NEXT = "2026-12-10T10:00"


@pytest.fixture(autouse=True)
def forget_last_call():
    prewarm.reset()
    yield
    prewarm.join(5)
    prewarm.reset()


def example_query(**overrides):
    query = {
        "origin": "Denver, CO",
        "destination": "Salt Lake City, UT",
        "departure": DENVER_NEXT,
        "tz": "America/Denver",
        "weight_lb": "35000",
        "interval_mi": "25",
    }
    return {**query, **overrides}


def test_next_full_hour_is_strictly_after_now_on_the_zone_clock():
    at = datetime(2026, 12, 10, 15, 0, tzinfo=UTC)
    assert prewarm.next_full_hour_local(at, "America/Denver").isoformat() == "2026-12-10T09:00:00"
    at = datetime(2026, 12, 10, 15, 30, tzinfo=UTC)
    assert prewarm.next_full_hour_local(at, "America/Chicago").isoformat() == "2026-12-10T10:00:00"
    at = datetime(2026, 12, 10, 23, 59, tzinfo=UTC)  # 16:59 in Denver: 17:00 is next
    assert prewarm.next_full_hour_local(at, "America/Denver").isoformat() == "2026-12-10T17:00:00"


def test_warm_plans_every_example_for_two_hours(client, world):
    done = prewarm.warm()
    assert [(d["label"], d["departure_local"], d["outcome"]) for d in done] == [
        ("Denver → Salt Lake City", "2026-12-10T09:00", "ok"),
        ("Denver → Salt Lake City", "2026-12-10T10:00", "ok"),
        ("Chicago → Minneapolis", "2026-12-10T10:00", "ok"),
        ("Chicago → Minneapolis", "2026-12-10T11:00", "ok"),
        ("Demo storm: Denver → Salt Lake City", "2026-12-10T09:00", "ok"),
        ("Demo storm: Denver → Salt Lake City", "2026-12-10T10:00", "ok"),
    ]


def test_a_click_on_an_example_is_served_from_the_cache(client, world):
    prewarm.warm()
    routing_calls = len(world.router.calls)
    weather_calls = len(world.weather.spot_calls)
    for query in (
        example_query(),
        example_query(departure="2026-12-10T10:00"),  # the hour after: a click just after the hour turns
        example_query(origin="denver,  co", destination="SALT LAKE CITY, ut"),  # spacing and case
        example_query(
            origin="Chicago, IL", destination="Minneapolis, MN", tz="America/Chicago", departure=CHICAGO_NEXT
        ),
    ):
        response = get(client, **query)
        assert response.status_code == 200
        assert response.json()["meta"]["timings_ms"].keys() == {"total"}  # a cache hit says only its own time
    assert len(world.router.calls) == routing_calls and len(world.weather.spot_calls) == weather_calls


def test_the_demo_example_is_cached_apart_from_the_live_one(client, world):
    prewarm.warm()
    calls = len(world.router.calls)
    demo = get(client, **example_query(scenario="demo"))
    assert demo.status_code == 200 and demo.json()["meta"]["timings_ms"].keys() == {"total"}
    assert demo.json()["request"]["scenario"] == "demo"
    assert len(world.router.calls) == calls


def test_prewarmed_plans_outlive_the_ten_minute_cron(client, world):
    from planner.clients import cache as wtr_cache

    assert wtr_cache.TTL_PLAN_PREWARM_S > 10 * 60
    assert wtr_cache.TTL_PLAN_PREWARM_S > wtr_cache.TTL_PLAN_S


def test_a_trip_that_fails_does_not_stop_the_others(client, world):
    world.geocoding.places.pop("chicago, il")
    done = prewarm.warm()
    outcomes = [d["outcome"] for d in done]
    assert outcomes == ["ok", "ok", "location_not_found", "location_not_found", "ok", "ok"]


def test_fixture_mode_skips_the_demo_storm(client, world):
    world.mode = "fixture"
    assert {d["label"] for d in prewarm.warm()} == {"Denver → Salt Lake City", "Chicago → Minneapolis"}


def test_the_endpoint_starts_once_and_then_asks_to_wait(client, world):
    first = client.get("/api/prewarm")
    assert first.status_code == 200 and first.json() == {"status": "started", "next_in_s": 0}
    prewarm.join(10)
    again = client.get("/api/prewarm")
    body = again.json()
    assert body["status"] == "recent" and 0 < body["next_in_s"] <= 300
    assert again["Cache-Control"] == "no-store"


def test_the_endpoint_ignores_any_input_and_plans_only_the_examples(client, world):
    client.get("/api/prewarm", {"origin": "Seattle, WA", "destination": "Spokane, WA"})
    prewarm.join(10)
    assert "seattle, wa" not in world.geocoding.calls and "Seattle, WA" not in world.geocoding.calls
    assert set(world.geocoding.calls) <= {
        "Denver, CO",
        "Salt Lake City, UT",
        "Chicago, IL",
        "Minneapolis, MN",
    }


def test_the_gap_between_two_honored_calls(world):
    assert prewarm.claim(1000.0) == 0.0
    assert prewarm.claim(1100.0) == pytest.approx(200.0)
    assert prewarm.claim(1299.0) == pytest.approx(1.0)
    assert prewarm.claim(1300.0) == 0.0  # five minutes after the one that ran


def test_the_endpoint_is_get_only(client, world):
    assert client.post("/api/prewarm").status_code == 405
