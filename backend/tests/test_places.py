"""Place labels ("City, ST"), ambiguous names and the country of a place."""

from __future__ import annotations

import pytest

from planner.clients.nominatim import (
    HttpGeocodeTransport,
    place_from_result,
    shape_results,
)

from .fakes import FakeClock, FakeResponse, FakeSession, deadline


def item(
    name, state_code, country="us", importance=0.6, addresstype="city", lat="39.7", lon="-105.0", **address
):
    return {
        "lat": lat,
        "lon": lon,
        "display_name": f"{name}, Some County, {state_code}, Somewhere",
        "name": name,
        "importance": importance,
        "addresstype": addresstype,
        "address": {
            "city": name,
            "state": f"State {state_code}",
            "ISO3166-2-lvl4": f"{country.upper()}-{state_code}",
            "country_code": country,
            **address,
        },
    }


def test_the_label_is_city_and_state_code():
    shaped = shape_results([item("Denver", "CO", importance=0.7)])
    assert shaped is not None
    assert shaped["label"] == "Denver, CO"
    assert shaped["country"] == "US"
    assert shaped["candidates"] == []
    assert shaped["display_name"].startswith("Denver, Some County")


def test_a_town_a_village_or_a_hamlet_is_named_like_a_city():
    result = item("Rock Springs", "WY")
    result["address"].pop("city")
    result["address"]["town"] = "Rock Springs"
    assert shape_results([result])["label"] == "Rock Springs, WY"


def test_canadian_places_use_the_province_code_and_the_country():
    shaped = shape_results([item("Toronto", "ON", country="ca", importance=0.77)])
    assert shaped["label"] == "Toronto, ON"
    assert shaped["country"] == "CA"


def test_a_business_keeps_its_name_in_front_of_the_city():
    result = item("Pilot Travel Center", "WY", addresstype="amenity", city="Cheyenne")
    assert shape_results([result])["label"] == "Pilot Travel Center, Cheyenne, WY"


def test_a_name_that_several_states_share_lists_the_others():
    results = [
        item("Springfield", "IL", importance=0.613, lat="39.8", lon="-89.6"),
        item("Springfield", "MA", importance=0.611, lat="42.1", lon="-72.6"),
        item("Springfield", "MO", importance=0.596, lat="37.2", lon="-93.3"),
        item("Springfield", "OH", importance=0.556, lat="39.9", lon="-83.8"),
        item("Springfield", "OR", importance=0.494, lat="44.0", lon="-123.0"),
        item("Springfield", "VT", importance=0.30, lat="43.3", lon="-72.5"),
    ]
    shaped = shape_results(results)
    assert shaped["label"] == "Springfield, IL"
    assert [c["label"] for c in shaped["candidates"]] == [
        "Springfield, MA",
        "Springfield, MO",
        "Springfield, OH",
        "Springfield, OR",
    ]
    assert shaped["candidates"][0] == {
        "query": "Springfield, MA",
        "label": "Springfield, MA",
        "lat": "42.1",
        "lon": "-72.6",
    }


def test_a_clear_winner_has_no_candidates():
    shaped = shape_results(
        [item("Toronto", "ON", country="ca", importance=0.775), item("Toronto", "IA", importance=0.46)]
    )
    assert shaped["candidates"] == []


def test_the_same_label_twice_is_not_a_candidate():
    shaped = shape_results([item("Denver", "CO", importance=0.7), item("Denver", "CO", importance=0.69)])
    assert shaped["candidates"] == []


def test_nothing_found_is_none():
    assert shape_results([]) is None


def test_a_result_without_address_details_falls_back_to_the_long_name():
    shaped = shape_results([{"lat": "1", "lon": "2", "display_name": "Denver, Colorado, United States"}])
    assert shaped["label"] == "Denver, Colorado, United States"
    assert shaped["country"] is None


def test_the_request_asks_for_five_results_with_address_details():
    clock = FakeClock()
    session = FakeSession(FakeResponse(200, [item("Denver", "CO")]))
    HttpGeocodeTransport("test-agent", clock, session).search("k", "Denver", "us,ca", deadline(clock))
    params = session.calls[0]["params"]
    assert params["limit"] == "5"
    assert params["addressdetails"] == "1"
    assert params["countrycodes"] == "us,ca"


def test_place_from_result_reads_label_country_and_candidates_and_ignores_bad_candidates():
    result = {
        "lat": "39.8",
        "lon": "-89.6",
        "display_name": "Springfield, Sangamon County, Illinois, United States",
        "label": "Springfield, IL",
        "country": "US",
        "candidates": [
            {"query": "Springfield, MO", "label": "Springfield, MO", "lat": "37.2", "lon": "-93.3"},
            {"query": "Broken", "label": "Broken", "lat": "x", "lon": "1"},
            "not a candidate",
        ],
    }
    place = place_from_result("Springfield", result)
    assert place.label == "Springfield, IL"
    assert place.full_label == "Springfield, Sangamon County, Illinois, United States"
    assert place.country == "US"
    assert [c.label for c in place.candidates] == ["Springfield, MO"]
    body = place.to_json()
    assert body["candidates"][0]["query"] == "Springfield, MO"
    assert body["country"] == "US"


def test_an_old_cached_result_without_the_new_fields_still_works():
    place = place_from_result("Denver", {"lat": "39.7", "lon": "-105", "display_name": "Denver, Colorado"})
    assert place.label == "Denver, Colorado"
    assert place.country is None
    assert place.candidates == ()
    assert "candidates" not in place.to_json()
    assert "country" not in place.to_json()


@pytest.mark.parametrize("country", ["USA", "u", 5, ""])
def test_a_bad_country_is_dropped_not_an_error(country):
    place = place_from_result("x", {"lat": "1", "lon": "2", "display_name": "x", "country": country})
    assert place.country is None


def test_the_county_of_the_same_name_is_not_another_place():
    county = item("Spokane County", "WA", importance=0.55, addresstype="county", lat="47.6", lon="-117.4")
    parish = item("Orleans Parish", "LA", importance=0.55, addresstype="administrative")
    city = item("Spokane", "WA", importance=0.62, lat="47.65", lon="-117.42")
    other = item("Spokane", "MO", importance=0.5, lat="37.0", lon="-93.0")
    shaped = shape_results([city, county, parish, other])
    assert [c["label"] for c in shaped["candidates"]] == ["Spokane, MO"]
