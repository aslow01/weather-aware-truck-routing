"""What a plan says about the road itself: passes, temperature, ice, gusts, states, night and freshness.

All through the real views with fake upstreams. The world's route is a straight line from Denver to Salt
Lake City; its elevation here has one mountain, a 3,000 m crest at longitude -108.
"""

from __future__ import annotations

import math

import pytest

from planner.clients.base import WeatherRun
from planner.errors import UpstreamError

from .conftest import DENVER, SLC
from .contract import check_plan
from .fakes import FakeElevation, FakePassNames, calm_series
from .test_api import get

CREST_LON = -108.0
CREST_M = 3000.0


def mountain(lat, lon):
    """1,500 m everywhere, a 1,500 m bump (a 9,800 ft pass) centred on longitude -108."""
    return 1500.0 + 1500.0 * math.exp(-(((lon - CREST_LON) / 0.5) ** 2))


def storm_on_the_mountain(world, snow_cm=6.0, base=None):
    """Calm in the valleys; heavy snow at the spots whose elevation is the crest's."""
    now_ts = int(world.clock.now().timestamp())

    def factory(spot):
        if spot.elev_m >= 2900:
            return calm_series(now_ts, snow=(snow_cm,) * 24 * 14, **(base or {}))
        return calm_series(now_ts, **(base or {}))

    world.weather.factory = factory


@pytest.fixture
def terrain(world):
    world.elevation = FakeElevation(mountain)
    world.passes = FakePassNames("Test Pass")
    storm_on_the_mountain(world)
    return world


def route_a(plan):
    return plan["routes"][0]


def crest_of(route):
    (checkpoint,) = [cp for cp in route["checkpoints"] if cp["high_point"]]
    return checkpoint


# --- High points -------------------------------------------------------------------------------------------


def test_the_pass_gets_a_checkpoint_of_its_own_with_the_weather_of_the_crest(client, terrain):
    plan = get(client).json()
    check_plan(plan)
    crest = crest_of(route_a(plan))
    assert crest["high_point"]["name"] == "Test Pass"
    assert crest["high_point"]["elevation_ft"] == pytest.approx(CREST_M / 0.3048, abs=40)
    assert crest["elevation_ft"] == crest["high_point"]["elevation_ft"]
    assert crest["weather"]["snow_in_hr"] > 2.0 and crest["level"] in ("severe", "no_travel")
    assert crest["lon"] == pytest.approx(CREST_LON, abs=0.05)
    assert [h["checkpoint_index"] for h in route_a(plan)["high_points"]] == [crest["index"]]
    assert route_a(plan)["high_points"][0]["name"] == "Test Pass"


def test_without_the_pass_checkpoint_the_same_storm_is_invisible(client, world):
    storm_on_the_mountain(world)  # no elevation provider: the old behavior
    plan = get(client).json()
    assert route_a(plan)["high_points"] == [] and route_a(plan)["elevation_profile"] is None
    assert {cp["level"] for cp in route_a(plan)["checkpoints"]} == {"low"}
    assert all(cp["high_point"] is None and cp["elevation_ft"] is None for cp in route_a(plan)["checkpoints"])


def test_every_checkpoint_has_its_road_elevation_and_the_spot_carries_it_to_the_forecast(client, terrain):
    plan = get(client).json()
    heights = [cp["elevation_ft"] for cp in route_a(plan)["checkpoints"]]
    assert all(isinstance(h, int) for h in heights)
    assert heights[0] == pytest.approx(1500 / 0.3048, rel=0.02)
    asked = set().union(*terrain.weather.spot_calls)
    assert any(spot.elev_m >= 2900 for spot in asked)
    assert all(spot.elev_m != -32768 for spot in asked)


def test_the_profile_is_sent_for_the_client_to_draw(client, terrain):
    profile = route_a(get(client).json())["elevation_profile"]
    assert profile["step_mi"] == 5.0
    assert len(profile["ft"]) == math.ceil(route_a(get(client).json())["distance_mi"] / 5) + 1
    assert max(profile["ft"]) == pytest.approx(CREST_M / 0.3048, abs=300)


def test_two_elevation_requests_per_plan_and_none_for_a_repeated_plan(client, terrain):
    get(client)
    assert len(terrain.elevation.calls) == 2  # the coarse profile, then the look at the crest
    get(client)
    assert len(terrain.elevation.calls) == 2  # the plan itself was cached


def test_the_regular_checkpoint_next_to_the_crest_is_replaced_by_it(client, terrain):
    miles = [cp["mile"] for cp in route_a(get(client).json())["checkpoints"]]
    crest = crest_of(route_a(get(client).json()))["mile"]
    others = [m for m in miles if m != crest]
    assert all(abs(m - crest) > 5 for m in others)  # none within five miles
    assert miles == sorted(miles)


def test_an_unnamed_pass_is_still_a_high_point(client, terrain):
    terrain.passes.name = None
    crest = crest_of(route_a(get(client).json()))
    assert crest["high_point"]["name"] is None and crest["high_point"]["elevation_ft"] > 9000


def test_a_slow_name_lookup_is_not_waited_for(client, terrain, monkeypatch):
    import threading
    import time

    from planner.services import plan as plan_service

    monkeypatch.setattr(plan_service, "EXTRAS_GRACE_S", 0.1)
    terrain.passes.hold = threading.Event()
    started = time.perf_counter()
    plan = get(client).json()
    assert time.perf_counter() - started < 3
    assert crest_of(route_a(plan))["high_point"]["name"] is None  # the plan went on without it
    terrain.passes.hold.set()  # let the background lookup finish


def test_a_failed_name_lookup_does_not_fail_the_plan(client, terrain):
    terrain.passes.error = UpstreamError("stops")
    crest = crest_of(route_a(get(client).json()))
    assert crest["high_point"]["name"] is None


def test_a_failed_elevation_lookup_is_a_plan_without_elevation_not_an_error(client, terrain):
    terrain.elevation.error = UpstreamError("elevation")
    response = get(client)
    assert response.status_code == 200
    assert route_a(response.json())["elevation_profile"] is None
    assert route_a(response.json())["high_points"] == []


def test_elevation_is_skipped_when_the_deadline_has_no_room(client, terrain, settings):
    settings.WTR_ELEVATION_BUDGET_S = 0.5
    assert route_a(get(client).json())["elevation_profile"] is None
    assert terrain.elevation.calls == []


def test_a_forced_checkpoint_changes_no_rule_only_where_the_forecast_is_read(client, terrain):
    """Same storm, same rules: with the crest read, the miles at the top are rated, nothing else differs."""
    with_pass = route_a(get(client).json())
    terrain.elevation = None
    without = route_a(get(client, weight_lb="35001").json())
    assert with_pass["summary"]["miles_by_level"]["low"] < without["summary"]["miles_by_level"]["low"]
    assert with_pass["distance_mi"] == without["distance_mi"]


def test_a_very_long_trip_spreads_the_profile_to_stay_within_the_point_budget(client, world):
    from .fakes import line, osrm_body, timed_route

    def long_route(offset):
        return line((39.0 + offset, -76.0), (39.0 + offset, -121.0), step_mi=10.0)

    world.router.handler = lambda *a: osrm_body(*(timed_route(long_route(o)) for o in (0.0, 1.5, -1.5)))
    world.geocoding.places["east"] = (39.0, -76.0)
    world.geocoding.places["west"] = (39.0, -121.0)
    world.elevation = FakeElevation(mountain)
    plan = get(
        client, origin="east", destination="west", interval_mi="25", departure="2026-12-15T08:00"
    ).json()
    asked = sum(len(call) for call in world.elevation.calls)
    assert asked <= 400  # the free tier counts every point
    assert all(r["elevation_profile"]["step_mi"] > 8 for r in plan["routes"])  # too coarse to look for passes
    assert all(r["high_points"] == [] for r in plan["routes"])
    assert len(world.elevation.calls) == 1  # no close look when there is nothing to look at


# --- Temperature, sky, ice, gusts ---------------------------------------------------------------------------


def test_temperature_sky_and_visibility_reach_every_checkpoint(client, world):
    now_ts = int(world.clock.now().timestamp())
    world.weather.factory = lambda spot: calm_series(
        now_ts, temp=-3.0, apparent=-9.0, code=73, visibility=800.0, pop=70, freezing=700
    )
    plan = get(client).json()
    check_plan(plan)
    weather = route_a(plan)["checkpoints"][3]["weather"]
    assert weather["temp_f"] == 27 and weather["feels_like_f"] == 16
    assert weather["condition"] == "snow" and weather["visibility_mi"] == 0.4  # 800 m, cut to 0.1 mi
    assert weather["precip_probability"] == 70 and weather["freezing_level_ft"] == 2300


def test_a_provider_that_gives_none_of_it_leaves_every_new_field_null(client, world):
    plan = get(client).json()
    check_plan(plan)
    for cp in route_a(plan)["checkpoints"]:
        w = cp["weather"]
        assert [w[k] for k in ("temp_f", "feels_like_f", "condition", "visibility_mi")] == [None] * 4
        assert w["is_day"] in (True, False)  # the sun needs no provider
    assert plan["conditions_now"]["origin"]["temp_f"] is None


def test_ice_is_an_advisory_over_the_stretch_and_changes_neither_levels_nor_scores(client, world):
    now_ts = int(world.clock.now().timestamp())
    rain = (1.2,) * 24 * 14  # mm in the hour: about 0.05 in/hr, a low rate
    world.weather.factory = lambda spot: calm_series(now_ts, rain=rain)
    plain = get(client).json()
    world.weather.factory = lambda spot: calm_series(now_ts, rain=rain, temp=-2.0)
    icy = get(client, weight_lb="35001").json()  # another weight: not the cached plan
    # Same trip, same rain, now below freezing:
    for a, b in zip(route_a(plain)["checkpoints"], route_a(icy)["checkpoints"], strict=True):
        assert (a["level"], a["score"], a["levels"]) == (b["level"], b["score"], b["levels"])
    assert route_a(plain)["summary"] == route_a(icy)["summary"]
    assert plain["recommendation"] == icy["recommendation"]
    assert route_a(plain)["advisories"] == []
    (advisory,) = [a for a in route_a(icy)["advisories"] if a["code"] == "ice_possible"]
    assert advisory["from_mi"] == 0.0 and advisory["to_mi"] == route_a(icy)["distance_mi"]
    assert advisory["params"] == {"temp_f": 28}
    assert advisory["eta_from_utc"] == route_a(icy)["checkpoints"][0]["eta_utc"]
    assert all("ice_possible" in cp["advisories"] for cp in route_a(icy)["checkpoints"])


def test_ice_stretches_are_joined_and_cover_the_miles_of_their_checkpoints(client, world):
    now_ts = int(world.clock.now().timestamp())

    def factory(spot):
        cold_rain = abs(spot.ilon + 10700) < 100  # only the western part of the trip
        return calm_series(now_ts, rain=1.0, temp=-1.0 if cold_rain else 6.0)

    world.weather.factory = factory
    route = route_a(get(client).json())
    ice = [a for a in route["advisories"] if a["code"] == "ice_possible"]
    assert len(ice) == 1
    flagged = [cp for cp in route["checkpoints"] if "ice_possible" in cp["advisories"]]
    assert flagged and ice[0]["from_mi"] < flagged[0]["mile"] <= flagged[-1]["mile"] < ice[0]["to_mi"] + 0.01
    assert ice[0]["eta_to_utc"] == flagged[-1]["eta_utc"]


def test_a_gust_advisory_is_worded_by_the_load_and_never_changes_the_level(client, world):
    now_ts = int(world.clock.now().timestamp())
    world.weather.factory = lambda spot: calm_series(now_ts, wind_kmh=20.0, gust=(95.0,) * 24 * 14)  # 59 mph
    light = route_a(get(client, weight_lb="20000").json())
    heavy = route_a(get(client, weight_lb="40000").json())
    (a,) = [x for x in light["advisories"] if x["code"] == "high_gusts"]
    assert a["params"] == {"gust_mph": 59, "weight_lb": 20000, "light_load": True}
    (b,) = [x for x in heavy["advisories"] if x["code"] == "high_gusts"]
    assert b["params"] == {"gust_mph": 59, "weight_lb": 40000, "light_load": False}
    assert {cp["level"] for cp in light["checkpoints"]} == {"low"}  # sustained wind is 12 mph


# --- Now, lead time, freshness, states, night -----------------------------------------------------------


def test_conditions_now_are_the_current_hour_at_both_ends(client, world):
    now_ts = int(world.clock.now().timestamp())
    world.weather.factory = lambda spot: calm_series(now_ts, temp=-3.0, apparent=-8.0, code=71, wind_kmh=30.0)
    now = get(client).json()["conditions_now"]
    for end in ("origin", "destination"):
        assert now[end]["time_utc"] == "2026-12-10T15:00:00Z"
        assert (now[end]["temp_f"], now[end]["feels_like_f"], now[end]["condition"]) == (27, 18, "snow_light")
        assert now[end]["wind_mph"] == 18


def test_conditions_now_are_null_when_the_series_does_not_reach_back_to_now(client, world):
    now_ts = int(world.clock.now().timestamp())
    world.weather.factory = lambda spot: calm_series(now_ts + 48 * 3600, hours=24 * 12)
    plan = get(client, departure="2026-12-12T16:00").json()
    assert plan["conditions_now"] == {"origin": None, "destination": None}


def test_lead_time_tags_and_the_far_departure_flag(client, world):
    near = get(client).json()  # leaves in 8 h
    assert near["meta"]["departure_lead_h"] == 8 and near["meta"]["far_departure"] is False
    tags = [cp["lead"] for cp in route_a(near)["checkpoints"]]
    assert tags[0] == "normal" and tags[-1] == "normal"
    far = get(client, departure="2026-12-15T08:00").json()  # 120 h ahead
    assert far["meta"]["departure_lead_h"] == 120 and far["meta"]["far_departure"] is True
    assert {cp["lead"] for cp in route_a(far)["checkpoints"]} == {"outlook"}
    assert route_a(far)["checkpoints"][0]["lead_hours"] == 120


@pytest.mark.parametrize(
    ("departure", "lead", "far"),
    [("2026-12-10T08:00", 0, False), ("2026-12-12T08:00", 48, False), ("2026-12-12T09:00", 49, True)],
)
def test_the_far_departure_limit_is_more_than_48_hours(client, world, departure, lead, far):
    meta = get(client, departure=departure).json()["meta"]
    assert (meta["departure_lead_h"], meta["far_departure"]) == (lead, far)


def test_the_lead_tag_changes_at_24_and_72_hours(client, world):
    plan = get(client, departure="2026-12-12T09:00").json()  # leaves in 49 h, a 9 h drive follows
    leads = {cp["lead_hours"]: cp["lead"] for cp in route_a(plan)["checkpoints"]}
    assert set(leads.values()) == {"trend"}
    assert all(24 <= h <= 72 for h in leads)


def test_the_model_run_and_the_fetch_time_are_in_the_meta(client, world):
    now_ts = int(world.clock.now().timestamp())
    world.weather.run = WeatherRun(1796950800, 1796956186)
    world.weather.factory = lambda spot: calm_series(now_ts, fetched_ts=now_ts - 600)
    meta = get(client).json()["meta"]
    assert meta["weather_run_utc"] == "2026-12-11T01:00:00Z" and meta["weather_model"] == "HRRR"
    assert meta["fetched_at"] == "2026-12-10T14:50:00Z"
    world.weather.run = None
    world.weather.factory = lambda spot: calm_series(now_ts)
    fresh = get(client, weight_lb="1000").json()["meta"]
    assert (fresh["weather_run_utc"], fresh["weather_model"], fresh["fetched_at"]) == (None, None, None)


def test_the_oldest_series_sets_the_fetch_time(client, world):
    now_ts = int(world.clock.now().timestamp())
    world.weather.factory = lambda spot: calm_series(now_ts, fetched_ts=now_ts - 60 * (spot.ilat % 50 + 1))
    stamp = get(client).json()["meta"]["fetched_at"]
    assert "2026-12-10T14:" in stamp


def test_the_states_of_the_route_come_with_their_road_information_sites(client, world):
    states = route_a(get(client).json())["states"]
    assert [s["code"] for s in states] == ["CO", "UT"]
    assert states[0]["road_info_url"] == "https://www.cotrip.org" and states[1]["name"] == "Utah"
    assert states[0]["from_mi"] == 0.0 and states[1]["to_mi"] == route_a(get(client).json())["distance_mi"]


def test_night_driving_is_counted_and_each_checkpoint_says_whether_the_sun_is_up(client, world):
    # 16:00 in Denver is 23:00Z; sunset is about 23:35Z, so almost the whole drive is in the dark.
    plan = get(client).json()
    route = route_a(plan)
    assert route["after_dark_min"] > 0.7 * route["driving_s"] / 60
    days = [cp["weather"]["is_day"] for cp in route["checkpoints"]]
    assert days[0] is True and days[-1] is False
    morning = route_a(get(client, departure="2026-12-10T08:00").json())  # 15:00Z: Denver 8 am
    assert morning["after_dark_min"] < route["after_dark_min"]


def test_the_golden_numbers_use_the_denver_and_slc_constants():
    assert DENVER[1] > CREST_LON > SLC[1]
