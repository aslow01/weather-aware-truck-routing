"""States crossed by a route, from rough boxes."""

from __future__ import annotations

from planner.domain.state_boxes import states_crossed

from .fakes import line

DENVER = (39.7392, -104.9903)
SLC = (40.7608, -111.8910)
CHICAGO = (41.8781, -87.6298)
MINNEAPOLIS = (44.9778, -93.2650)


def test_denver_to_salt_lake_city_crosses_colorado_wyoming_and_utah():
    # Cheyenne is in the way of the real route (I-25 north, then I-80 west); the straight line is not enough.
    path = line(DENVER, (41.14, -104.82)) + line((41.14, -104.82), (41.3, -106.0)) + line((41.3, -106.0), SLC)
    assert states_crossed(path) == ("CO", "UT", "WY")


def test_chicago_to_minneapolis_crosses_illinois_wisconsin_and_minnesota():
    found = states_crossed(line(CHICAGO, MINNEAPOLIS))
    assert {"IL", "WI", "MN"} <= set(found)


def test_a_city_is_in_its_own_state():
    for point, code in (
        (DENVER, "CO"),
        (SLC, "UT"),
        (CHICAGO, "IL"),
        (MINNEAPOLIS, "MN"),
        ((47.6, -122.3), "WA"),
    ):
        assert code in states_crossed([point])


def test_canada_has_no_state():
    assert states_crossed([(51.05, -114.07), (53.55, -113.49)]) == ()  # Calgary, Edmonton


def test_a_point_near_a_border_includes_the_neighbor():
    assert {"CO", "WY"} <= set(states_crossed([(40.95, -105.0)]))
