"""Well-known mountain crossings of the US road network: name and the elevation signed on the road.

Why a table. The elevation model (90 m ground) reads the mountain, not the road: above a tunnel it reports the
summit over the bore (the Eisenhower Tunnel sits at 11,158 ft, the ground over it is 12,205 ft), and a pass
differs from its signed height by up to 150 ft. OpenStreetMap names come from a search around the crest and
can name the next road over (Loveland Pass, a different road, for the Eisenhower Tunnel), or arrive late or
not at all when the search servers are slow. A high point within a few miles of an entry here takes the
entry's name and signed elevation, so the forecast is read at the height of the road.

Coordinates are the crest or the middle of the tunnel to about a mile; heights are in feet as signed or
published by the state transportation departments. An entry is used only when the model's own elevation is
within `MAX_DISAGREEMENT_FT` of it (more for tunnels), so a wrong match cannot move a forecast far.
"""

from __future__ import annotations

from dataclasses import dataclass, replace

from .elevation import FT, ElevationProfile
from .geometry import haversine_mi
from .models import HighPoint

MATCH_RADIUS_MI = 4.5  # the crest the model finds can be a few miles from the sign
MAX_DISAGREEMENT_FT = 700.0
TUNNEL_MAX_DISAGREEMENT_FT = 1500.0
TUNNEL_CLAMP_MI = 5.0  # along the road, either side of a tunnel (one profile step)


@dataclass(frozen=True)
class Crossing:
    name: str
    lat: float
    lon: float
    elevation_ft: int
    tunnel: bool = False

    @property
    def elevation_m(self) -> float:
        return self.elevation_ft * FT


def _c(name: str, lat: float, lon: float, ft: int, tunnel: bool = False) -> Crossing:
    return Crossing(name, lat, lon, ft, tunnel)


CROSSINGS: tuple[Crossing, ...] = (
    # Washington, Oregon, Idaho, Montana
    _c("Snoqualmie Pass", 47.4283, -121.4170, 3022),
    _c("Stevens Pass", 47.7458, -121.0892, 4061),
    _c("White Pass", 46.6406, -121.3811, 4500),
    _c("Chinook Pass", 46.8700, -121.5133, 5432),
    _c("Blewett Pass", 47.3315, -120.5775, 4102),
    _c("Washington Pass", 48.5254, -120.6486, 5477),
    _c("Santiam Pass", 44.4167, -121.8667, 4817),
    _c("Siskiyou Summit", 42.0511, -122.6045, 4310),
    _c("Lookout Pass", 47.4565, -115.6958, 4710),
    _c("Lolo Pass", 46.6361, -114.5800, 5235),
    _c("Galena Summit", 43.8750, -114.7167, 8701),
    _c("Monida Pass", 44.5610, -112.3200, 6870),
    _c("Homestake Pass", 45.9369, -112.4192, 6329),
    _c("MacDonald Pass", 46.5845, -112.3128, 6325),
    _c("Bozeman Pass", 45.6447, -110.8606, 5702),
    _c("Marias Pass", 48.3167, -113.3500, 5213),
    # California, Nevada
    _c("Donner Summit", 39.3153, -120.3267, 7239),
    _c("Echo Summit", 38.8118, -120.0314, 7382),
    _c("Carson Pass", 38.6925, -119.9889, 8574),
    _c("Tioga Pass", 37.9108, -119.2575, 9943),
    _c("Sonora Pass", 38.3269, -119.6372, 9624),
    _c("Tejon Pass", 34.8043, -118.8798, 4144),
    _c("Cajon Pass", 34.3090, -117.4730, 3777),
    _c("Mount Rose Summit", 39.3153, -119.9122, 8911),
    # Utah, Wyoming
    _c("Parleys Summit", 40.7276, -111.5654, 7120),
    _c("Soldier Summit", 39.9344, -111.0889, 7477),
    _c("Sherman Summit", 41.2744, -105.3706, 8640),
    _c("Teton Pass", 43.4953, -110.9347, 8431),
    _c("Togwotee Pass", 43.7469, -110.0644, 9658),
    _c("Targhee Pass", 44.6786, -111.2661, 7072),
    _c("South Pass", 42.3417, -108.9000, 7412),
    # Colorado, New Mexico
    _c("Vail Pass", 39.5326, -106.2169, 10662),
    _c("Eisenhower Tunnel (I-70)", 39.6786, -105.9114, 11158, tunnel=True),
    _c("Loveland Pass", 39.6640, -105.8785, 11990),
    _c("Berthoud Pass", 39.7978, -105.7773, 11307),
    _c("Rabbit Ears Pass", 40.3703, -106.6103, 9426),
    _c("Fremont Pass", 39.3550, -106.1930, 11318),
    _c("Tennessee Pass", 39.3611, -106.3125, 10424),
    _c("Kenosha Pass", 39.4128, -105.7563, 10001),
    _c("Monarch Pass", 38.4957, -106.3317, 11312),
    _c("Wolf Creek Pass", 37.4814, -106.7936, 10857),
    _c("Raton Pass", 36.9990, -104.4958, 7834),
    _c("Glorieta Pass", 35.5733, -105.7569, 7503),
)


def known_crossing(high: HighPoint) -> Crossing | None:
    """The nearest table entry within 4.5 miles of a high point whose model elevation roughly agrees."""
    best: tuple[float, Crossing] | None = None
    for crossing in CROSSINGS:
        distance = haversine_mi(high.lat, high.lon, crossing.lat, crossing.lon)
        if distance > MATCH_RADIUS_MI:
            continue
        limit = TUNNEL_MAX_DISAGREEMENT_FT if crossing.tunnel else MAX_DISAGREEMENT_FT
        if abs(high.elevation_m - crossing.elevation_m) / FT > limit:
            continue
        if best is None or distance < best[0]:
            best = (distance, crossing)
    return None if best is None else best[1]


def with_known_crossing(high: HighPoint) -> tuple[HighPoint, Crossing | None]:
    """The high point at the signed elevation and under the signed name, when the table knows it."""
    crossing = known_crossing(high)
    if crossing is None:
        return high, None
    shift = crossing.elevation_m - high.elevation_m
    fixed = replace(
        high,
        elevation_m=crossing.elevation_m,
        relief_m=max(high.relief_m + shift, 0.0),
        other_side_m=max(high.other_side_m + shift, 0.0),
        name=crossing.name,
    )
    return fixed, crossing


def clamp_around(profile: ElevationProfile, mile: float, ceiling_m: float) -> ElevationProfile:
    """Profile samples within a few miles of a tunnel cannot be higher than the road in the tunnel."""
    meters = tuple(
        min(m, ceiling_m) if abs(x - mile) <= TUNNEL_CLAMP_MI else m
        for x, m in zip(profile.miles, profile.meters, strict=True)
    )
    return replace(profile, meters=meters)
