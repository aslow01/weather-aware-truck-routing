"""Truck-relevant stops from Overpass elements: classification, hostile input, ranking. Pure functions."""

from __future__ import annotations

import pytest

from planner.domain.stops import (
    KINDS,
    classify,
    clean_text,
    find_nearby,
    parse_overpass,
)


def node(osm_id, lat, lon, **tags):
    return {"type": "node", "id": osm_id, "lat": lat, "lon": lon, "tags": tags}


def way(osm_id, lat, lon, **tags):
    return {"type": "way", "id": osm_id, "center": {"lat": lat, "lon": lon}, "tags": tags}


def body(*elements):
    return {"version": 0.6, "elements": list(elements)}


# --- classify ------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("tags", "kind"),
    [
        ({"amenity": "truck_stop"}, "truck_stop"),
        ({"highway": "services"}, "service_area"),
        ({"highway": "rest_area"}, "rest_area"),
        ({"amenity": "fuel", "hgv": "yes"}, "fuel"),
        ({"amenity": "fuel", "hgv": "designated"}, "fuel"),
        ({"amenity": "fuel", "fuel:HGV_diesel": "yes"}, "fuel"),
        ({"amenity": "parking", "hgv": "yes"}, "parking"),
        ({"amenity": "parking", "hgv": "designated"}, "parking"),
        ({"amenity": "parking", "capacity:hgv": "12"}, "parking"),
        ({"amenity": "fuel"}, None),  # a plain gas station says nothing about trucks
        ({"amenity": "fuel", "hgv": "no"}, None),
        ({"amenity": "parking"}, None),
        ({"amenity": "parking", "hgv": "no", "capacity:hgv": "3"}, None),
        ({"amenity": "truck_stop", "access": "private"}, None),
        ({"highway": "rest_area", "access": "no"}, None),
        ({"amenity": "cafe"}, None),
        ({}, None),
    ],
)
def test_classify(tags, kind):
    assert classify(tags) == kind


def test_a_combined_place_takes_the_strongest_kind():
    assert classify({"amenity": "fuel", "hgv": "yes", "highway": "services"}) == "service_area"
    assert classify({"amenity": "truck_stop", "highway": "rest_area"}) == "truck_stop"
    assert KINDS == ("truck_stop", "service_area", "rest_area", "fuel", "parking")


# --- parse ---------------------------------------------------------------------------------------------


def test_parse_reads_nodes_and_ways_with_a_center():
    found = parse_overpass(
        body(
            node(1, 39.7, -104.9, amenity="fuel", hgv="yes", name="Pilot Travel Center", brand="Pilot"),
            way(2, 39.71, -104.91, highway="rest_area", name="Rest Area 12"),
        )
    )
    assert [c["id"] for c in found] == ["node/1", "way/2"]
    first = found[0]
    assert first["kind"] == "fuel" and first["name"] == "Pilot Travel Center" and first["brand"] == "Pilot"
    assert first["hgv"] == "yes" and first["osm_url"] == "https://www.openstreetmap.org/node/1"
    assert (found[1]["lat"], found[1]["lon"]) == (39.71, -104.91)


def test_parse_reads_the_truck_details():
    (c,) = parse_overpass(
        body(
            node(
                5,
                40.0,
                -105.0,
                amenity="fuel",
                hgv="designated",
                **{
                    "fuel:HGV_diesel": "yes",
                    "capacity:hgv": "40",
                    "toilets": "yes",
                    "shower": "no",
                    "opening_hours": "24/7",
                },
            )
        )
    )
    assert c["hgv"] == "designated" and c["hgv_diesel"] is True and c["hgv_spaces"] == 40
    assert c["toilets"] is True and c["shower"] is False and c["open_24_7"] is True


def test_unknown_details_stay_null():
    (c,) = parse_overpass(body(node(6, 40.0, -105.0, highway="rest_area")))
    assert c["hgv"] == "unknown"
    assert c["hgv_diesel"] is None and c["hgv_spaces"] is None
    assert c["toilets"] is None and c["shower"] is None and c["open_24_7"] is None
    assert c["name"] is None and c["brand"] is None


def test_parse_skips_hostile_or_broken_elements():
    found = parse_overpass(
        body(
            "not a dict",
            {"type": "node", "id": 1, "lat": "x", "lon": 2, "tags": {"amenity": "truck_stop"}},
            {"type": "node", "id": 2, "lat": 95, "lon": 0, "tags": {"amenity": "truck_stop"}},
            {"type": "node", "id": 3, "lat": float("nan"), "lon": 0, "tags": {"amenity": "truck_stop"}},
            {"type": "relation", "id": 4, "tags": {"amenity": "truck_stop"}},  # no center
            {"type": "planet", "id": 5, "lat": 1, "lon": 1, "tags": {"amenity": "truck_stop"}},
            {"type": "node", "id": -6, "lat": 1, "lon": 1, "tags": {"amenity": "truck_stop"}},
            {"type": "node", "id": True, "lat": 1, "lon": 1, "tags": {"amenity": "truck_stop"}},
            {"type": "node", "id": 7, "lat": 1, "lon": 1, "tags": "oops"},
            node(8, 1, 1, amenity="truck_stop", name="OK"),
        )
    )
    assert [c["id"] for c in found] == ["node/8"]


@pytest.mark.parametrize("bad", [None, [], "x", {"elements": "no"}, {}, {"elements": None}])
def test_parse_rejects_a_payload_without_elements(bad):
    with pytest.raises(ValueError):
        parse_overpass(bad)


def test_text_is_cleaned_and_bounded():
    assert clean_text("  Love's \u202e Travel\u0000 Stop \n ") == "Love's Travel Stop"
    assert clean_text("x" * 500) == "x" * 80
    assert clean_text("   ") is None and clean_text(42) is None and clean_text(None) is None
    (c,) = parse_overpass(body(node(9, 1, 1, amenity="truck_stop", name="<script>alert(1)</script>")))
    assert c["name"] == "<script>alert(1)</script>"  # data, never markup: the front end renders text only


def test_duplicate_places_collapse_to_the_strongest():
    found = parse_overpass(
        body(
            node(1, 39.7000, -104.9000, amenity="fuel", hgv="yes", name="Pilot"),
            way(2, 39.7003, -104.9002, highway="services", name="Pilot"),
            node(3, 39.7003, -104.9002, amenity="fuel", hgv="yes", name="Another"),
        )
    )
    assert sorted(c["id"] for c in found) == ["node/3", "way/2"]


# --- nearby ---------------------------------------------------------------------------------------------


def candidates():
    return parse_overpass(
        body(
            node(1, 39.74, -104.99, amenity="fuel", hgv="yes", name="Near fuel"),
            node(2, 39.80, -104.99, amenity="truck_stop", name="Truck stop"),
            way(3, 39.76, -104.99, highway="rest_area", name="Rest"),
            node(4, 39.74, -105.30, amenity="parking", hgv="designated", name="Far parking"),
            node(5, 39.745, -104.99, amenity="parking", hgv="yes"),
        )
    )


def test_nearest_first_with_rounded_distance_and_radius():
    found = find_nearby(candidates(), 39.7392, -104.9903, radius_mi=10, limit=10)
    assert [c["id"] for c in found] == ["node/1", "node/5", "way/3", "node/2"]  # node/4 is 16 mi away
    assert found[0]["distance_mi"] == pytest.approx(0.1, abs=0.05)
    assert all(isinstance(c["distance_mi"], float) for c in found)
    assert [c["distance_mi"] for c in found] == sorted(c["distance_mi"] for c in found)


def test_limit_and_empty():
    assert len(find_nearby(candidates(), 39.7392, -104.9903, 10, 2)) == 2
    assert find_nearby([], 39.7, -104.9, 10, 5) == []


def test_need_rest_leaves_out_fuel_only_places():
    found = find_nearby(candidates(), 39.7392, -104.9903, 10, 10, need="rest")
    assert {c["kind"] for c in found} <= {"truck_stop", "service_area", "rest_area", "parking"}
    assert "node/1" not in [c["id"] for c in found]


def test_need_fuel_keeps_fuel_and_services():
    found = find_nearby(candidates(), 39.7392, -104.9903, 10, 10, need="fuel")
    assert {c["kind"] for c in found} <= {"truck_stop", "service_area", "fuel"}
    assert "node/1" in [c["id"] for c in found]


def test_ties_break_by_kind_then_id():
    same = parse_overpass(
        body(
            node(20, 40.0, -105.0, amenity="parking", hgv="yes", name="P"),
            node(10, 40.0, -105.0, amenity="truck_stop", name="T"),
        )
    )
    assert [c["id"] for c in find_nearby(same, 40.0, -105.0, 10, 5)] == ["node/10", "node/20"]
