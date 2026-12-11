"""Zone checks and the coarse estimate used when the forecast provider names no zone."""

from __future__ import annotations

import pytest

from planner.domain.timezones import estimate_zone, valid_zone


@pytest.mark.parametrize(
    ("place", "lat", "lon", "zone"),
    [
        ("Denver", 39.74, -104.99, "America/Denver"),
        ("Salt Lake City", 40.76, -111.89, "America/Denver"),
        ("Chicago", 41.88, -87.63, "America/Chicago"),
        ("Minneapolis", 44.98, -93.27, "America/Chicago"),
        ("Dallas", 32.78, -96.80, "America/Chicago"),
        ("Atlanta", 33.75, -84.39, "America/New_York"),
        ("New York", 40.71, -74.01, "America/New_York"),
        ("Toronto", 43.65, -79.38, "America/New_York"),
        ("Seattle", 47.61, -122.33, "America/Los_Angeles"),
        ("Spokane", 47.66, -117.43, "America/Los_Angeles"),
        ("Las Vegas", 36.17, -115.14, "America/Los_Angeles"),
        ("Phoenix", 33.45, -112.07, "America/Phoenix"),
        ("Boise", 43.62, -116.20, "America/Boise"),
        ("Coeur d'Alene", 47.68, -116.78, "America/Los_Angeles"),  # the Idaho panhandle is on Pacific time
        ("Lewiston", 46.42, -117.02, "America/Los_Angeles"),
        ("Missoula", 46.87, -114.00, "America/Boise"),
        ("Cheyenne", 41.14, -104.82, "America/Denver"),
    ],
)
def test_the_estimate_is_right_for_the_big_places(place, lat, lon, zone):
    assert estimate_zone(lat, lon) == zone, place


def test_valid_zone_accepts_iana_names_only():
    assert valid_zone("America/Denver") == "America/Denver"
    for bad in (None, 5, "", "Mars/Olympus", "x" * 80, "America/Denver\n"):
        assert valid_zone(bad) is None
