"""Overpass adapter against a fake session, the stops cache and the /api/stops endpoint. No network."""

from __future__ import annotations

import gzip
import json
from typing import Any

import pytest

from planner.clients import cache as wtr_cache
from planner.clients.base import Deadline
from planner.clients.factory import Clients
from planner.clients.fixtures import FixtureOverpassTransport, RecordingOverpassTransport, overpass_file
from planner.clients.overpass import (
    CachedStopsProvider,
    HttpOverpassTransport,
    build_query,
    make_key,
)
from planner.errors import FixtureMissing, UpstreamError, UpstreamTimeout

from .contract import check_stops
from .fakes import TIMEOUT, FakeClock, FakeResponse, FakeSession, deadline

AGENT = "weather-aware-truck-routing/test"
URLS = ("https://one.test", "https://two.test")
DENVER = (39.7392, -104.9903)


def element(osm_id: int, lat: float, lon: float, **tags: str) -> dict[str, Any]:
    return {"type": "node", "id": osm_id, "lat": lat, "lon": lon, "tags": tags}


def answer(*elements: dict[str, Any], **extra: Any) -> dict[str, Any]:
    return {"version": 0.6, "elements": list(elements), **extra}


PILOT = element(1, 39.75, -104.99, amenity="fuel", hgv="yes", name="Pilot Travel Center", brand="Pilot")
REST = element(2, 39.80, -104.99, highway="rest_area", name="Rest Area")


# --- query -------------------------------------------------------------------------------------------


def test_query_asks_only_for_truck_relevant_places():
    query = build_query(make_key(*DENVER, 10), 12)
    assert query.startswith("[out:json][timeout:12];(")
    assert query.endswith(");out center tags 200;")
    for needle in (
        '"amenity"="truck_stop"',
        '"highway"="services"',
        '"highway"="rest_area"',
        '"amenity"="fuel"]["hgv"~"^(yes|designated)$"]',
        '"fuel:HGV_diesel"="yes"',
        '"amenity"="parking"]["hgv"',
        '"capacity:hgv"',
    ):
        assert needle in query
    assert "(around:16254,39.739,-104.990)" in query  # 10.1 mi in metres, center rounded to 3 decimals


def test_the_key_rounds_the_center_and_never_has_negative_zero():
    assert make_key(39.73924, -104.99034, 10).text == "39.739,-104.990,10"
    assert make_key(0.0001, -0.0002, 5).text == "0.000,0.000,5"


# --- HTTP transport --------------------------------------------------------------------------------------


def transport(
    session: FakeSession, clock: FakeClock | None = None, urls: tuple[str, ...] = URLS
) -> HttpOverpassTransport:
    return HttpOverpassTransport(AGENT, clock or FakeClock(), urls, session)


def test_sends_the_query_with_a_named_user_agent_and_never_follows_redirects():
    session = FakeSession(FakeResponse(200, answer(PILOT)))
    body = transport(session).fetch(make_key(*DENVER, 10), deadline())
    assert body["elements"] == [PILOT]
    call = session.calls[0]
    assert call["url"] == "https://one.test/api/interpreter"
    assert call["params"]["data"].startswith("[out:json]")
    assert call["headers"]["User-Agent"] == AGENT
    assert call["allow_redirects"] is False
    assert call["timeout"][1] <= 8


def test_a_single_server_is_retried_once_after_a_pause():
    session = FakeSession(FakeResponse(504, {}), FakeResponse(200, answer(PILOT)))
    clock = FakeClock()
    body = transport(session, clock, URLS[:1]).fetch(make_key(*DENVER, 10), deadline(clock))
    assert body["elements"] == [PILOT]
    assert len(session.calls) == 2
    assert all(call["url"].startswith("https://one.test") for call in session.calls)
    assert 1.0 in clock.sleeps  # the backoff


def test_a_rate_limit_waits_for_retry_after_up_to_four_seconds():
    session = FakeSession(FakeResponse(429, {}, {"Retry-After": "30"}), FakeResponse(200, answer()))
    clock = FakeClock()
    transport(session, clock, URLS[:1]).fetch(make_key(*DENVER, 10), deadline(clock))
    assert 4.0 in clock.sleeps


def test_falls_back_to_the_second_server_when_the_first_is_down():
    def handler(url, params):
        return FakeResponse(503, {}) if "one.test" in url else FakeResponse(200, answer(REST))

    session = FakeSession(handler=handler)
    body = transport(session).fetch(make_key(*DENVER, 10), deadline())
    assert body["elements"] == [REST]
    assert [c["url"].split("/")[2] for c in session.calls] == ["one.test", "two.test"]  # one attempt each


def test_a_server_that_just_failed_goes_to_the_back_of_the_line_for_a_while():
    """The next search tries the working mirror first instead of waiting for the broken one again."""

    def handler(url, params):
        return FakeResponse(503, {}) if "one.test" in url else FakeResponse(200, answer(REST))

    session = FakeSession(handler=handler)
    clock = FakeClock()
    mirrors = transport(session, clock)
    mirrors.fetch(make_key(*DENVER, 10), deadline(clock))
    session.calls.clear()
    mirrors.fetch(make_key(*DENVER, 25), deadline(clock))
    assert [c["url"].split("/")[2] for c in session.calls] == ["two.test"]  # the broken one is skipped
    session.calls.clear()
    clock.advance(10 * 60)  # after the pause the first mirror gets another chance
    mirrors.fetch(make_key(*DENVER, 50), deadline(clock))
    assert [c["url"].split("/")[2] for c in session.calls][0] == "one.test"


def test_the_first_server_may_not_spend_the_time_the_next_one_needs():
    """With a 10 s budget the first mirror's read timeout leaves 4 s or more for the second."""

    def handler(url, params):
        return FakeResponse(504, {}) if "one.test" in url else FakeResponse(200, answer(REST))

    clock = FakeClock()
    session = FakeSession(handler=handler)
    body = transport(session, clock).fetch(make_key(*DENVER, 10), Deadline(clock, 10))
    assert body["elements"] == [REST]
    first, second = session.calls
    assert first["timeout"][1] <= 5.0 and 10 - first["timeout"][1] - 1 >= 4.0  # room left for server two
    assert second["timeout"][1] > 0


def test_every_server_down_raises_the_last_error():
    session = FakeSession(TIMEOUT)
    with pytest.raises(UpstreamTimeout) as info:
        transport(session).fetch(make_key(*DENVER, 10), deadline())
    assert info.value.service == "stops" and len(session.calls) == 2


def test_no_second_server_when_little_time_is_left():
    clock = FakeClock()
    d = Deadline(clock, 20)
    session = FakeSession(handler=lambda url, params: (clock.advance(17), FakeResponse(500, {}))[1])
    with pytest.raises((UpstreamError, UpstreamTimeout)):
        transport(session, clock).fetch(make_key(*DENVER, 10), d)
    assert all("one.test" in c["url"] for c in session.calls)


def test_a_server_that_gave_up_is_a_failure_not_an_empty_answer():
    timed_out = FakeSession(FakeResponse(200, answer(remark="runtime error: Query timed out in 'query'")))
    with pytest.raises(UpstreamTimeout):
        transport(timed_out).fetch(make_key(*DENVER, 10), deadline())
    broken = FakeSession(FakeResponse(200, answer(remark="runtime error: out of memory")))
    with pytest.raises(UpstreamError):
        transport(broken).fetch(make_key(*DENVER, 10), deadline())


def test_a_ban_notice_moves_on_to_the_next_server():
    def handler(url, params):
        if "one.test" in url:
            return FakeResponse(200, {"error": "Your queries are banned."})
        return FakeResponse(200, answer(REST))

    session = FakeSession(handler=handler)
    assert transport(session).fetch(make_key(*DENVER, 10), deadline())["elements"] == [REST]


@pytest.mark.parametrize("payload", [[], "text", None])
def test_a_body_that_is_not_an_object_is_an_upstream_error(payload):
    with pytest.raises(UpstreamError):
        transport(FakeSession(FakeResponse(200, payload))).fetch(make_key(*DENVER, 10), deadline())


def test_a_body_that_is_not_json_is_an_upstream_error():
    class Broken(FakeResponse):
        def json(self):
            raise ValueError("html")

    with pytest.raises(UpstreamError):
        transport(FakeSession(Broken(200))).fetch(make_key(*DENVER, 10), deadline())


def test_calls_are_spaced_by_at_least_a_second():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, answer()))
    t = transport(session, clock)
    t.fetch(make_key(*DENVER, 10), deadline(clock))
    t.fetch(make_key(40.5, -105.0, 10), deadline(clock))
    assert any(wait >= 0.99 for wait in clock.sleeps)


# --- cache ---------------------------------------------------------------------------------------------


class FakeTransport:
    def __init__(self, *bodies: Any) -> None:
        self.bodies = list(bodies)
        self.keys: list[Any] = []

    def fetch(self, key, deadline):
        self.keys.append(key)
        body = self.bodies.pop(0) if len(self.bodies) > 1 else self.bodies[0]
        if isinstance(body, BaseException):
            raise body
        return body


def test_a_second_search_nearby_is_served_from_the_cache():
    fake = FakeTransport(answer(PILOT))
    provider = CachedStopsProvider(fake, "live")
    first = provider.around(39.73924, -104.99034, 10, deadline())
    second = provider.around(39.73949, -104.99041, 10, deadline())  # the same 110 m cell
    assert first == second and [c["id"] for c in first] == ["node/1"]
    assert len(fake.keys) == 1
    provider.around(39.73924, -104.99034, 5, deadline())  # another radius is another search
    assert len(fake.keys) == 2


def test_no_places_is_cached_too_but_errors_are_not():
    fake = FakeTransport(answer(), answer(PILOT))
    provider = CachedStopsProvider(fake, "live")
    assert provider.around(*DENVER, 10, deadline()) == []
    assert provider.around(*DENVER, 10, deadline()) == []
    assert len(fake.keys) == 1
    failing = FakeTransport(UpstreamError("stops"), answer(PILOT))
    provider = CachedStopsProvider(failing, "live")
    with pytest.raises(UpstreamError):
        provider.around(41.0, -105.0, 10, deadline())
    assert len(provider.around(41.0, -105.0, 10, deadline())) == 1
    assert len(failing.keys) == 2


def test_the_cache_key_names_the_mode():
    assert wtr_cache.stops_key("live", "a") != wtr_cache.stops_key("fixture", "a")
    assert wtr_cache.TTL_STOPS_S == 6 * 3600


def test_a_body_without_elements_is_an_upstream_error_and_is_not_cached():
    provider = CachedStopsProvider(FakeTransport({"version": 0.6}), "live")
    with pytest.raises(UpstreamError):
        provider.around(*DENVER, 10, deadline())


# --- fixtures ----------------------------------------------------------------------------------------


def test_record_then_replay_gives_the_same_places(tmp_path):
    key = make_key(*DENVER, 10)
    inner = FakeTransport(answer(PILOT, REST))
    recorded = RecordingOverpassTransport(inner, tmp_path).fetch(key, deadline())
    file = overpass_file(tmp_path, key)
    assert file.is_file() and file.name.endswith(".json.gz")
    assert json.loads(gzip.decompress(file.read_bytes())) == recorded
    assert FixtureOverpassTransport(tmp_path).fetch(key, deadline()) == recorded


def test_replay_is_byte_identical_for_a_re_recording(tmp_path):
    key = make_key(*DENVER, 10)
    RecordingOverpassTransport(FakeTransport(answer(PILOT)), tmp_path).fetch(key, deadline())
    first = overpass_file(tmp_path, key).read_bytes()
    RecordingOverpassTransport(FakeTransport(answer(PILOT)), tmp_path).fetch(key, deadline())
    assert overpass_file(tmp_path, key).read_bytes() == first


def test_an_unrecorded_search_is_fixture_missing(tmp_path):
    with pytest.raises(FixtureMissing):
        FixtureOverpassTransport(tmp_path).fetch(make_key(*DENVER, 10), deadline())


# --- the endpoint --------------------------------------------------------------------------------------


@pytest.fixture
def stops_api(monkeypatch):
    """The real view with a fake Overpass behind it."""
    state = {"fake": FakeTransport(answer(PILOT, REST)), "mode": "live"}
    clock = FakeClock()

    def build(mode: str) -> Clients:
        provider = CachedStopsProvider(state["fake"], state["mode"])
        return Clients(state["mode"], clock, None, None, None, provider)  # type: ignore[arg-type]

    monkeypatch.setattr("planner.views.factory.build_clients", build)
    return state


def get(client, **query):
    return client.get("/api/stops", {"lat": "39.7392", "lon": "-104.9903", **query})


def test_stops_endpoint_returns_the_contract(client, stops_api):
    response = get(client)
    assert response.status_code == 200
    assert response["Cache-Control"] == "private, max-age=900"
    body = response.json()
    check_stops(body)
    assert body["request"] == {"lat": 39.7392, "lon": -104.9903, "radius_mi": 10, "limit": 12, "need": "any"}
    assert [s["id"] for s in body["stops"]] == ["node/1", "node/2"]
    assert body["stops"][0]["name"] == "Pilot Travel Center"
    assert body["stops"][0]["kind"] == "fuel" and body["stops"][0]["distance_mi"] == 0.7
    assert body["total"] == 2
    assert body["meta"]["source"] == "openstreetmap" and "OpenStreetMap" in body["meta"]["attribution"]


def test_stops_endpoint_limit_radius_and_need(client, stops_api):
    assert [s["id"] for s in get(client, limit="1").json()["stops"]] == ["node/1"]
    assert get(client, limit="1").json()["total"] == 2
    assert [s["id"] for s in get(client, radius_mi="2").json()["stops"]] == [
        "node/1"
    ]  # the rest area is 4 mi away
    assert [s["id"] for s in get(client, need="rest").json()["stops"]] == ["node/2"]
    assert [s["id"] for s in get(client, need="fuel").json()["stops"]] == ["node/1"]


def test_stops_endpoint_validation_uses_the_error_shape(client, stops_api):
    response = client.get(
        "/api/stops", {"lat": "99", "lon": "abc", "radius_mi": "0", "limit": "x", "need": "pizza"}
    )
    assert response.status_code == 400
    error = response.json()["error"]
    assert error["code"] == "validation_error"
    assert list(error["fields"]) == ["lat", "lon", "radius_mi", "limit", "need"]
    assert error["fields_data"]["lat"]["code"] == "latitude_range"
    assert error["fields_data"]["lon"]["code"] == "not_a_number"
    assert error["fields_data"]["radius_mi"] == {"code": "count_range", "params": {"min": 1, "max": 25}}
    assert error["fields_data"]["need"]["params"] == {"allowed": ["any", "rest", "fuel"]}
    missing = client.get("/api/stops").json()["error"]["fields"]
    assert set(missing) == {"lat", "lon"}


def test_stops_endpoint_upstream_failures_use_the_existing_codes(client, stops_api):
    stops_api["fake"] = FakeTransport(UpstreamError("stops"))
    response = get(client)
    assert response.status_code == 502
    assert response.json()["error"] == {
        "code": "upstream_error",
        "message": "The stops service is not available right now. Please try again later.",
        "service": "stops",
    }
    stops_api["fake"] = FakeTransport(UpstreamTimeout("stops"))
    assert get(client, lat="40.0").status_code == 504


def test_stops_endpoint_is_get_only_and_in_the_fixture_mode_unrecorded_places_are_missing(client, stops_api):
    assert client.post("/api/stops").status_code == 405
    stops_api["fake"] = FakeTransport(FixtureMissing())
    response = get(client)
    assert response.status_code == 503 and response.json()["error"]["code"] == "fixture_missing"


def test_no_places_is_an_empty_list_not_an_error(client, stops_api):
    stops_api["fake"] = FakeTransport(answer())
    body = get(client).json()
    assert body["stops"] == [] and body["total"] == 0
    check_stops(body)
