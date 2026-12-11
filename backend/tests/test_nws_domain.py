"""NWS alerts along a route: categories, polygons, zone ids and the time overlap with the truck."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from planner.clients.osrm import parse_response
from planner.domain.nws import (
    Alert,
    alert_url,
    alerts_along,
    categorize,
    parse_alerts,
    parse_shape,
    relevant_to_window,
    simplify_ring,
    zone_id,
    zones_needed,
)
from planner.domain.sampling import parse_route

from .fakes import line, osrm_body, osrm_route

DEPARTURE = int(datetime(2026, 12, 10, 15, 0, tzinfo=UTC).timestamp())
# Straight west to east at 40 N: 400 miles at 20 m/s (44.7 mph), no breaks, so mile m is reached at
# DEPARTURE + m / 44.7 hours.
START, END = (40.0, -112.0), (40.0, -104.0)
ROUTE = parse_route(parse_response(osrm_body(osrm_route(line(START, END), speed_mps=20.0))).routes[0])


def box(south, north, west, east):
    """A GeoJSON polygon (lon, lat) around the area."""
    ring = [[west, south], [east, south], [east, north], [west, north], [west, south]]
    return {"type": "Polygon", "coordinates": [ring]}


def ts(hours: float) -> int:
    return DEPARTURE + int(hours * 3600)


def iso(seconds: int) -> str:
    return datetime.fromtimestamp(seconds, UTC).isoformat()


def feature(event="High Wind Warning", start=None, end=None, zones=("WYZ106",), geometry=None, **extra):
    props = {
        "id": f"urn:oid:{event}-{start}",
        "event": event,
        "severity": "Severe",
        "onset": iso(start) if start is not None else None,
        "effective": iso(start) if start is not None else None,
        "ends": iso(end) if end is not None else None,
        "expires": iso(end) if end is not None else None,
        "headline": f"{event} issued",
        "areaDesc": "Somewhere",
        "senderName": "NWS Cheyenne WY",
        "messageType": "Alert",
        "status": "Actual",
        "affectedZones": [f"https://api.weather.gov/zones/forecast/{z}" for z in zones],
        "parameters": {"AWIPSidentifier": ["NPWCYS"]},
    }
    props.update(extra)
    return {"type": "Feature", "geometry": geometry, "properties": props}


def alerts_of(*features) -> list[Alert]:
    return parse_alerts({"features": list(features)})


def zone(south=39.5, north=40.5, west=-109.0, east=-108.0):
    return parse_shape(box(south, north, west, east))


def run(alerts, zones):
    return alerts_along(ROUTE, DEPARTURE, alerts, zones)


# --- categories ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("event", "category"),
    [
        ("High Wind Warning", "wind"),
        ("Wind Advisory", "wind"),
        ("Wind Chill Warning", "cold"),
        ("Extreme Cold Warning", "cold"),
        ("Winter Storm Warning", "winter"),
        ("Winter Weather Advisory", "winter"),
        ("Blizzard Warning", "winter"),
        ("Ice Storm Warning", "winter"),
        ("Snow Squall Warning", "winter"),
        ("Dense Fog Advisory", "visibility"),
        ("Freezing Fog Advisory", "visibility"),
        ("Blowing Dust Advisory", "visibility"),
        ("Flash Flood Warning", "flood"),
        ("Flood Watch", "flood"),
        ("Tornado Warning", "storm"),
        ("Severe Thunderstorm Warning", "storm"),
        ("Red Flag Warning", None),
        ("Excessive Heat Warning", None),
        ("Small Craft Advisory", None),
        ("Coastal Flood Advisory", None),
        ("Beach Hazards Statement", None),
        ("Freeze Warning", None),
        ("Special Weather Statement", "storm"),
        ("Cold Weather Advisory", "cold"),
        ("Air Quality Alert", None),
    ],
)
def test_only_events_that_concern_a_truck_are_kept(event, category):
    assert categorize(event) == category


# --- parsing ---------------------------------------------------------------------------------------


def test_parse_keeps_the_fields_a_dispatcher_needs():
    (alert,) = alerts_of(feature(start=ts(1), end=ts(9)))
    assert (alert.event, alert.category, alert.severity) == ("High Wind Warning", "wind", "Severe")
    assert alert.zone_ids == ("WYZ106",)
    assert (alert.start_ts, alert.end_ts) == (ts(1), ts(9))
    assert alert.office == "CYS" and alert.sender == "NWS Cheyenne WY"
    assert alert_url(alert) == (
        "https://forecast.weather.gov/wwamap/wwatxtget.php?cwa=CYS&wwa=High%20Wind%20Warning"
    )


def test_parse_drops_cancellations_tests_other_events_and_alerts_without_area_or_time():
    kept = feature(start=ts(0), end=ts(5))
    dropped = [
        feature(event="Red Flag Warning", start=ts(0), end=ts(5)),
        feature(start=ts(0), end=ts(5), messageType="Cancel"),
        feature(start=ts(0), end=ts(5), status="Test"),
        feature(start=None, end=None),
        feature(start=ts(0), end=ts(5), zones=(), geometry=None),
        {"properties": "broken"},
        "broken",
    ]
    assert len(alerts_of(kept, *dropped)) == 1
    assert parse_alerts(None) == [] and parse_alerts({"features": 3}) == []


def test_onset_falls_back_to_effective_and_ends_to_expires():
    (alert,) = alerts_of(feature(start=ts(2), end=ts(8), onset=None, ends=None))
    assert (alert.start_ts, alert.end_ts) == (ts(2), ts(8))


def test_zone_ids_are_taken_only_from_well_formed_urls():
    assert zone_id("https://api.weather.gov/zones/forecast/WYZ106") == "WYZ106"
    assert zone_id("COZ043") == "COZ043"
    for bad in ("https://evil.example/../../etc/passwd", "WYZ1060", "wyz106", "", None, 5):
        assert zone_id(bad) is None


def test_zones_needed_skips_alerts_that_carry_their_own_polygon():
    own = feature(zones=("WYZ001",), geometry=box(39, 41, -109, -108), start=ts(0), end=ts(5))
    other = feature(event="Wind Advisory", zones=("WYZ106", "COZ043"), start=ts(0), end=ts(5))
    assert zones_needed(alerts_of(own, other)) == ["WYZ106", "COZ043"]


def test_relevant_to_window():
    (alert,) = alerts_of(feature(start=ts(10), end=ts(20)))
    assert relevant_to_window(alert, ts(0), ts(12))
    assert not relevant_to_window(alert, ts(0), ts(9))
    assert not relevant_to_window(alert, ts(21), ts(30))


# --- geometry --------------------------------------------------------------------------------------


def test_shapes_contain_their_inside_and_not_their_outside():
    shape = zone()
    assert shape.contains(40.0, -108.5)
    assert not shape.contains(40.0, -107.5)
    assert not shape.contains(41.0, -108.5)


def test_a_multipolygon_is_all_of_its_parts():
    shape = parse_shape(
        {
            "type": "MultiPolygon",
            "coordinates": [box(39, 40, -110, -109)["coordinates"], box(39, 40, -106, -105)["coordinates"]],
        }
    )
    assert shape.contains(39.5, -109.5) and shape.contains(39.5, -105.5)
    assert not shape.contains(39.5, -107.5)


def test_bad_geometry_is_none():
    for bad in (
        None,
        {"type": "Point", "coordinates": [1, 2]},
        {"type": "Polygon", "coordinates": "x"},
        {"type": "Polygon", "coordinates": [[["a", "b"]]]},
    ):
        assert parse_shape(bad) is None


def test_simplification_removes_points_but_keeps_the_outline():
    import math

    circle = [
        (40 + 0.5 * math.sin(t / 500 * 2 * math.pi), -108 + 0.5 * math.cos(t / 500 * 2 * math.pi))
        for t in range(500)
    ]
    simple = simplify_ring(circle)
    assert 8 <= len(simple) < 150
    shape = parse_shape({"type": "Polygon", "coordinates": [[[lon, lat] for lat, lon in circle]]})
    assert shape.contains(40.0, -108.0) and not shape.contains(40.6, -108.0)
    assert shape.contains(40.45, -108.0) and not shape.contains(40.54, -108.0)


# --- along the route -------------------------------------------------------------------------------


def test_a_warning_over_the_road_gives_the_miles_and_the_times_the_truck_is_there():
    (found,) = run(alerts_of(feature(start=ts(-1), end=ts(20))), {"WYZ106": zone()})
    # The zone spans lon -109 .. -108 on a route that runs -112 .. -104 (53 miles a degree): miles 159-212.
    assert 157 <= found.from_mi <= 161
    assert 210 <= found.to_mi <= 214
    assert found.eta_from_ts < found.eta_to_ts
    assert found.alert.event == "High Wind Warning"


def test_a_warning_that_ended_before_the_truck_arrives_does_not_count():
    # The truck reaches mile 159 about 3.6 h after departure; the warning ended 2 h after.
    assert run(alerts_of(feature(start=ts(-5), end=ts(2))), {"WYZ106": zone()}) == []


def test_a_warning_that_starts_after_the_truck_has_passed_does_not_count():
    assert run(alerts_of(feature(start=ts(6), end=ts(12))), {"WYZ106": zone()}) == []


def test_a_warning_that_ends_while_the_truck_is_inside_cuts_the_stretch():
    # Mile 159 at 3.6 h, mile 212 at 4.7 h: the warning ends at 4 h, about mile 179.
    (found,) = run(alerts_of(feature(start=ts(0), end=ts(4))), {"WYZ106": zone()})
    assert 157 <= found.from_mi <= 161
    assert 170 <= found.to_mi <= 185


def test_a_zone_off_the_road_does_not_count():
    far = zone(south=41.5, north=42.5)
    assert run(alerts_of(feature(start=ts(-1), end=ts(20))), {"WYZ106": far}) == []


def test_an_alert_with_its_own_polygon_needs_no_zone():
    own = feature(zones=(), geometry=box(39.5, 40.5, -109, -108), start=ts(-1), end=ts(20))
    (found,) = run(alerts_of(own), {})
    assert 157 <= found.from_mi <= 161


def test_a_missing_zone_is_skipped_not_an_error():
    assert run(alerts_of(feature(start=ts(-1), end=ts(20))), {}) == []


def test_several_zones_of_one_alert_join_when_they_touch():
    zones = {"WYZ106": zone(west=-109, east=-108.5), "WYZ107": zone(west=-108.5, east=-108)}
    (found,) = run(alerts_of(feature(start=ts(-1), end=ts(20), zones=("WYZ106", "WYZ107"))), zones)
    assert 210 <= found.to_mi <= 214


def test_an_alert_met_twice_gives_two_stretches():
    zones = {"A": zone(west=-111, east=-110.5), "B": zone(west=-106, east=-105.5)}
    # zone ids must look like NWS ids
    zones = {"WYZ001": zones["A"], "WYZ002": zones["B"]}
    (found_a, found_b) = run(alerts_of(feature(start=ts(-1), end=ts(20), zones=("WYZ001", "WYZ002"))), zones)
    assert found_a.to_mi < found_b.from_mi


def test_results_are_sorted_by_where_they_start():
    zones = {"WYZ001": zone(west=-106, east=-105.5), "WYZ002": zone(west=-111, east=-110.5)}
    found = run(
        alerts_of(
            feature(event="High Wind Warning", start=ts(-1), end=ts(20), zones=("WYZ001",)),
            feature(event="Winter Storm Warning", start=ts(-1), end=ts(20), zones=("WYZ002",)),
        ),
        zones,
    )
    assert [f.alert.event for f in found] == ["Winter Storm Warning", "High Wind Warning"]


def test_alerts_of_the_same_event_side_by_side_become_one_stretch():
    zones = {"WYZ001": zone(west=-110, east=-109.2), "WYZ002": zone(west=-109.2, east=-108.5)}
    found = run(
        alerts_of(
            feature(start=ts(-1), end=ts(20), zones=("WYZ001",), id="urn:a", severity="Moderate"),
            feature(start=ts(-1), end=ts(20), zones=("WYZ002",), id="urn:b", severity="Severe"),
        ),
        zones,
    )
    assert len(found) == 1
    assert found[0].alert.severity == "Severe"
    assert found[0].to_mi - found[0].from_mi > 50


def test_different_events_on_the_same_road_stay_apart():
    zones = {"WYZ001": zone()}
    found = run(
        alerts_of(
            feature(event="High Wind Warning", start=ts(-1), end=ts(20), zones=("WYZ001",)),
            feature(event="Winter Storm Warning", start=ts(-1), end=ts(20), zones=("WYZ001",)),
        ),
        zones,
    )
    assert sorted(f.alert.event for f in found) == ["High Wind Warning", "Winter Storm Warning"]


def test_at_most_twelve_entries_and_the_most_severe_are_kept():
    from planner.domain.nws import MAX_PER_ROUTE

    zones = {}
    alerts = []
    for k in range(MAX_PER_ROUTE + 4):
        name = f"WYZ{k:03d}"
        west = -111.9 + k * 0.4
        zones[name] = zone(west=west, east=west + 0.1)
        severity = "Extreme" if k == 15 else "Minor"
        alerts.append(feature(start=ts(-1), end=ts(40), zones=(name,), id=f"urn:{k}", severity=severity))
    found = run(alerts_of(*alerts), zones)
    assert len(found) == MAX_PER_ROUTE
    assert any(f.alert.severity == "Extreme" for f in found)


# --- hostile text ----------------------------------------------------------------------------------


def test_text_from_the_nws_loses_control_and_invisible_characters():
    (alert,) = alerts_of(
        feature(start=ts(1), end=ts(9), headline="High\x00 Wind\x1b[31m  Warning\u202e until\u200b noon")
    )
    assert alert.headline == "High Wind[31m Warning until noon"


def test_an_event_that_is_not_plain_words_is_dropped_and_never_reaches_a_link():
    assert (
        alerts_of(feature("Dense Fog Advisory&x=<img src=x onerror=alert(1)>", start=ts(1), end=ts(9))) == []
    )
    (alert,) = alerts_of(feature(start=ts(1), end=ts(9)))
    assert "&x=" not in (alert_url(alert) or "")


def test_the_alert_link_quotes_the_event():
    (alert,) = alerts_of(feature("Winter Storm Warning", start=ts(1), end=ts(9)))
    assert alert_url(alert).endswith("&wwa=Winter%20Storm%20Warning")


def test_many_alerts_over_a_long_road_still_come_out_right():
    """Cells and boxes only choose which road samples a polygon is tested against: the answer is the same."""
    inside = zone(39.5, 40.5, -109.0, -108.0)
    elsewhere = [zone(10.0 + k, 10.5 + k, -90.0, -89.0) for k in range(60)]
    alerts = alerts_of(*[feature(zones=(f"WYZ{k:03d}",), start=ts(0), end=ts(20)) for k in range(61)])
    shapes = {f"WYZ{k:03d}": z for k, z in enumerate([inside, *elsewhere])}
    found = alerts_along(ROUTE, DEPARTURE, alerts, shapes)
    assert len(found) == 1 and 150 <= found[0].from_mi <= 165
