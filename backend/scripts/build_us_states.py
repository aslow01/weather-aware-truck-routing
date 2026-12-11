"""Build `planner/data/us_states.json`: coarse US state outlines for "which states does a route cross".

Source: US Census Bureau cartographic boundary file `cb_2022_us_state_20m` (public domain), downloaded
by hand. The script reads the shapefile with the standard library only, simplifies every ring
(Douglas-Peucker, about 3 km), drops tiny islands and writes one compact JSON file.

    python -I scripts/build_us_states.py path/to/cb_2022_us_state_20m.shp planner/data/us_states.json

The outlines are only good for naming the states a road passes through, not for surveying: a point within
a few kilometres of a border can land on either side.
"""

from __future__ import annotations

import json
import struct
import sys
from pathlib import Path

TOLERANCE_DEG = 0.03
MIN_RING_AREA_DEG2 = 0.25  # drops small islands; the Alaska and Hawaii main bodies are far larger


def read_dbf(path: Path) -> list[dict[str, str]]:
    data = path.read_bytes()
    count, header_len, record_len = struct.unpack("<xxxxIHH", data[:12])
    fields = []
    pos = 32
    while data[pos] != 0x0D:
        name = data[pos : pos + 11].split(b"\0")[0].decode("ascii")
        length = data[pos + 16]
        fields.append((name, length))
        pos += 32
    rows = []
    for i in range(count):
        record = data[header_len + i * record_len : header_len + (i + 1) * record_len]
        offset = 1
        row = {}
        for name, length in fields:
            row[name] = record[offset : offset + length].decode("utf-8").strip()
            offset += length
        rows.append(row)
    return rows


def read_polygons(path: Path) -> list[list[list[tuple[float, float]]]]:
    """One entry per record: its rings as lists of (lon, lat)."""
    data = path.read_bytes()
    pos = 100
    records = []
    while pos < len(data):
        _, content_len = struct.unpack(">ii", data[pos : pos + 8])
        body = data[pos + 8 : pos + 8 + content_len * 2]
        pos += 8 + content_len * 2
        shape_type = struct.unpack("<i", body[:4])[0]
        if shape_type == 0:
            records.append([])
            continue
        assert shape_type == 5, shape_type
        n_parts, n_points = struct.unpack("<ii", body[36:44])
        parts = struct.unpack(f"<{n_parts}i", body[44 : 44 + 4 * n_parts])
        start = 44 + 4 * n_parts
        points = [struct.unpack("<dd", body[start + 16 * k : start + 16 * k + 16]) for k in range(n_points)]
        bounds = [*parts, n_points]
        records.append([points[bounds[k] : bounds[k + 1]] for k in range(n_parts)])
    return records


def area(ring: list[tuple[float, float]]) -> float:
    return abs(sum(x1 * y2 - x2 * y1 for (x1, y1), (x2, y2) in zip(ring, ring[1:], strict=False))) / 2


def simplify(points: list[tuple[float, float]], tol: float) -> list[tuple[float, float]]:
    """Iterative Douglas-Peucker."""
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        (x1, y1), (x2, y2) = points[a], points[b]
        dx, dy = x2 - x1, y2 - y1
        norm = (dx * dx + dy * dy) ** 0.5
        best, index = 0.0, -1
        for i in range(a + 1, b):
            x, y = points[i]
            d = (
                ((x - x1) ** 2 + (y - y1) ** 2) ** 0.5
                if norm == 0
                else abs(dy * (x - x1) - dx * (y - y1)) / norm
            )
            if d > best:
                best, index = d, i
        if best > tol:
            keep[index] = True
            stack += [(a, index), (index, b)]
    return [p for p, k in zip(points, keep, strict=True) if k]


def main(shp: Path, out: Path) -> None:
    rows = read_dbf(shp.with_suffix(".dbf"))
    polygons = read_polygons(shp)
    states = {}
    for row, rings in zip(rows, polygons, strict=True):
        if row["STUSPS"] in ("PR", "VI", "GU", "MP", "AS"):
            continue
        kept = []
        largest = max(rings, key=area)
        for ring in rings:
            if area(ring) < MIN_RING_AREA_DEG2 and ring is not largest:
                continue
            simple = simplify(ring, 0.005 if ring is largest and area(ring) < 0.1 else TOLERANCE_DEG)
            if len(simple) >= 4:
                kept.append([[round(x, 2), round(y, 2)] for x, y in simple])
        states[row["STUSPS"]] = {"name": row["NAME"], "rings": kept}
    out.write_text(json.dumps(states, separators=(",", ":"), sort_keys=True), encoding="utf-8")
    points = sum(len(r) for s in states.values() for r in s["rings"])
    print(f"{len(states)} states, {points} points, {out.stat().st_size} bytes")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
