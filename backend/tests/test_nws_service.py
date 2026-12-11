"""NWS provider and service: caches, failures that never stop a plan, partial answers, the UA."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from planner.clients.base import Deadline
from planner.clients.nws import HttpNwsTransport, NwsProvider, NwsUnavailable
from planner.clients.osrm import parse_response
from planner.domain.sampling import parse_route
from planner.errors import UpstreamError, UpstreamTimeout
from planner.services import nws as service

from .fakes import (
    FakeClock,
    FakeNwsTransport,
    FakeResponse,
    FakeSession,
    deadline,
    line,
    osrm_body,
    osrm_route,
)
from .test_nws_domain import box, feature, iso, ts

DEPARTURE = int(datetime(2026, 12, 10, 15, 0, tzinfo=UTC).timestamp())
ROUTE = parse_route(
    parse_response(osrm_body(osrm_route(line((40.0, -112.0), (40.0, -104.0)), speed_mps=20.0))).routes[0]
)
UA = "(rutas.matiasormeno.com.ar, https://github.com/aslow01/weather-aware-truck-routing)"
ZONE_GEOMETRY = box(39.5, 40.5, -109.0, -108.0)


def provider(transport, clock=None, mode="live"):
    return NwsProvider(transport, mode, clock or FakeClock())


def body(*features):
    return {"features": list(features)}


def wind(**kw):
    return feature(start=ts(-1), end=ts(30), **kw)


def collect(transport, routes=(ROUTE,), clock=None):
    clock = clock or FakeClock()
    return service.collect(routes, DEPARTURE, provider(transport, clock), deadline(clock))


# --- the HTTP transport -----------------------------------------------------------------------------


def test_the_request_names_the_states_and_the_user_agent_has_no_email():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, {"features": []}))
    HttpNwsTransport(UA, clock, session=session).alerts(("CO", "UT", "WY"), deadline(clock))
    call = session.calls[0]
    assert call["url"] == "https://api.weather.gov/alerts/active"
    assert call["params"] == {"area": "CO,UT,WY", "status": "actual"}
    assert "@" not in call["headers"]["User-Agent"]
    assert call["headers"]["User-Agent"] == UA
    assert call["timeout"][1] <= 4.0


def test_a_zone_the_nws_does_not_know_is_none_not_an_error():
    clock = FakeClock()
    session = FakeSession(FakeResponse(404, {"title": "Not found"}))
    assert HttpNwsTransport(UA, clock, session=session).zone("WYZ999", deadline(clock)) is None
    assert session.calls[0]["url"].endswith("/zones/forecast/WYZ999")


def test_a_county_is_fetched_from_the_county_endpoint():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, {"geometry": None}))
    HttpNwsTransport(UA, clock, session=session).zone("ALC001", deadline(clock))
    assert session.calls[0]["url"].endswith("/zones/county/ALC001")


def test_the_default_user_agent_is_the_agreed_one_and_has_no_email(settings):
    assert settings.WTR_NWS_USER_AGENT == UA
    assert "@" not in settings.WTR_NWS_USER_AGENT


# --- the provider ---------------------------------------------------------------------------------


def test_alerts_are_cached_for_the_next_plan():
    transport = FakeNwsTransport(body(wind()))
    p = provider(transport)
    first, fetched = p.active_alerts(("CO", "WY"), deadline())
    second, _ = p.active_alerts(("CO", "WY"), deadline())
    assert len(transport.alert_calls) == 1
    assert first == second and len(first) == 1 and fetched == int(FakeClock().now().timestamp())
    p.active_alerts(("CO", "UT"), deadline())
    assert len(transport.alert_calls) == 2


@pytest.mark.parametrize("error", [UpstreamError("alerts"), UpstreamTimeout("alerts"), ValueError("x")])
def test_a_failure_is_remembered_so_the_next_plan_does_not_wait_again(error):
    transport = FakeNwsTransport(fail=error)
    p = provider(transport)
    for _ in range(3):
        with pytest.raises(NwsUnavailable):
            p.active_alerts(("CO",), deadline())
    assert len(transport.alert_calls) == 1


def test_zone_borders_are_cached_for_a_day_and_a_failed_zone_is_retried():
    transport = FakeNwsTransport(zones={"WYZ106": ZONE_GEOMETRY}, zone_fail={"WYZ107"})
    p = provider(transport)
    shapes, missing = p.zones(["WYZ106", "WYZ107"], deadline())
    assert list(shapes) == ["WYZ106"] and missing == ["WYZ107"]
    p.zones(["WYZ106", "WYZ107"], deadline())
    assert transport.zone_calls.count("WYZ106") == 1  # cached
    assert transport.zone_calls.count("WYZ107") == 2  # a failure is not remembered


def test_a_zone_without_border_is_asked_once_and_reported_missing():
    transport = FakeNwsTransport(zones={})
    p = provider(transport)
    assert p.zones(["WYZ001"], deadline())[1] == ["WYZ001"]
    assert p.zones(["WYZ001"], deadline())[1] == ["WYZ001"]
    assert transport.zone_calls == ["WYZ001"]


def test_at_most_eighty_uncached_zones_are_fetched_per_request():
    ids = [f"WYZ{k:03d}" for k in range(100)]
    transport = FakeNwsTransport(zones={z: ZONE_GEOMETRY for z in ids})
    shapes, missing = provider(transport).zones(ids, deadline())
    assert len(shapes) == 80 and len(missing) == 20
    assert len(transport.zone_calls) == 80


def test_the_alerts_budget_is_small_and_never_more_than_the_request_has_left():
    clock = FakeClock()
    p = provider(FakeNwsTransport(), clock)
    assert p.budget(Deadline(clock, 50)).remaining() == pytest.approx(5.0)
    assert p.budget(Deadline(clock, 12)).remaining() == pytest.approx(5.0)
    assert p.budget(Deadline(clock, 10)).remaining() == pytest.approx(4.0)
    with pytest.raises(NwsUnavailable):
        p.budget(Deadline(clock, 5))


# --- the service ----------------------------------------------------------------------------------


def test_a_warning_on_the_road_comes_back_with_miles_and_status_ok():
    transport = FakeNwsTransport(body(wind()), {"WYZ106": ZONE_GEOMETRY})
    outcome = collect(transport)
    assert outcome.status == "ok" and outcome.alert_count == 1
    (entry,) = outcome.per_route[0]
    assert 157 <= entry.from_mi <= 161 and 210 <= entry.to_mi <= 214
    assert transport.alert_calls == [("CO", "NE", "UT")]  # padded boxes: the route ends near Nebraska


def test_no_alerts_is_ok_and_no_zone_is_fetched():
    transport = FakeNwsTransport(body())
    outcome = collect(transport)
    assert outcome.status == "ok" and outcome.per_route == ((),) and outcome.alert_count == 0
    assert transport.zone_calls == []


def test_an_alert_outside_the_trip_window_never_fetches_its_zone():
    old = feature(start=ts(-30), end=ts(-10))
    later = feature(start=ts(60), end=ts(70))
    transport = FakeNwsTransport(body(old, later), {"WYZ106": ZONE_GEOMETRY})
    outcome = collect(transport)
    assert outcome.status == "ok" and outcome.per_route == ((),)
    assert transport.zone_calls == []


def test_an_alert_that_ends_before_the_truck_reaches_its_miles_is_not_on_the_route():
    # In force during the trip window (it ends 2 h after departure) but the truck gets to miles 159-212 only
    # 3.6 h in: it has ended by then, so no chip, and the plan's alert count does not include it.
    ends_early = feature(start=ts(-5), end=ts(2))
    ends_late = feature(event="Winter Storm Warning", start=ts(-5), end=ts(30), id="urn:oid:late")
    transport = FakeNwsTransport(body(ends_early, ends_late), {"WYZ106": ZONE_GEOMETRY})
    outcome = collect(transport)
    assert [e.alert.event for e in outcome.per_route[0]] == ["Winter Storm Warning"]
    assert outcome.alert_count == 1


def test_an_alert_that_starts_after_the_departure_keeps_its_own_start():
    later = feature(start=ts(3), end=ts(30))  # starts while the truck is on the way, before its miles
    transport = FakeNwsTransport(body(later), {"WYZ106": ZONE_GEOMETRY})
    (entry,) = collect(transport).per_route[0]
    assert entry.alert.start_ts == ts(3) and entry.alert.start_ts > DEPARTURE
    assert entry.eta_from_ts >= entry.alert.start_ts


def test_a_zone_that_could_not_be_fetched_makes_the_answer_partial_not_wrong():
    transport = FakeNwsTransport(
        body(wind(zones=("WYZ106",)), wind(zones=("WYZ107",), event="Winter Storm Warning")),
        {"WYZ106": ZONE_GEOMETRY},
        zone_fail={"WYZ107"},
    )
    outcome = collect(transport)
    assert outcome.status == "partial"
    assert [e.alert.event for e in outcome.per_route[0]] == ["High Wind Warning"]


def test_the_nws_down_means_unavailable_and_the_plan_goes_on():
    outcome = collect(FakeNwsTransport(fail=UpstreamError("alerts")))
    assert outcome.status == "unavailable" and outcome.per_route == ((),) and outcome.fetched_ts is None


def test_no_provider_is_unavailable():
    clock = FakeClock()
    outcome = service.collect((ROUTE, ROUTE), DEPARTURE, None, deadline(clock))
    assert outcome.status == "unavailable" and len(outcome.per_route) == 2


def test_a_trip_outside_the_us_is_not_covered_and_asks_nothing():
    canada = parse_route(
        parse_response(osrm_body(osrm_route(line((51.0, -114.0), (53.5, -113.5)), speed_mps=20.0))).routes[0]
    )
    transport = FakeNwsTransport()
    clock = FakeClock()
    outcome = service.collect((canada,), DEPARTURE, provider(transport, clock), deadline(clock))
    assert outcome.status == "not_covered" and transport.alert_calls == []


def test_two_routes_get_their_own_alerts():
    north = parse_route(
        parse_response(osrm_body(osrm_route(line((43.0, -112.0), (43.0, -104.0)), speed_mps=20.0))).routes[0]
    )
    transport = FakeNwsTransport(body(wind()), {"WYZ106": ZONE_GEOMETRY})
    outcome = collect(transport, routes=(ROUTE, north))
    assert len(outcome.per_route[0]) == 1 and outcome.per_route[1] == ()


def test_the_alert_json_and_meta():
    transport = FakeNwsTransport(body(wind()), {"WYZ106": ZONE_GEOMETRY})
    outcome = collect(transport)
    item = service.alert_json(outcome.per_route[0][0], "America/Denver")
    assert (
        item["event"] == "High Wind Warning" and item["category"] == "wind" and item["tz"] == "America/Denver"
    )
    assert item["ends_utc"].endswith("Z") and item["eta_from_utc"] < item["eta_to_utc"]
    assert item["url"].startswith("https://forecast.weather.gov/")
    meta = service.meta_json(outcome)
    assert (
        meta["status"] == "ok" and meta["alert_count"] == 1 and meta["fetched_at"] == "2026-12-10T15:00:00Z"
    )
    assert iso(ts(0))  # helper used by the domain tests stays importable
