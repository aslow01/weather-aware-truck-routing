"""Regenerate shared/risk-cases.json. Run from the repository root:

    python backend/tests/data/make_risk_cases.py

The expected levels are written by hand (Table A, Table B, the load matrix) or computed by the small
independent oracle below (seeded random cases). Both the pytest suite and the Vitest suite
 assert every row.
"""

from __future__ import annotations

import json
import random
from decimal import Decimal as D
from pathlib import Path

OUT = Path(__file__).resolve().parents[3] / "shared" / "risk-cases.json"
R35, R45, NONE = "severe_wind_35_44_over_40000_lb", "no_travel_wind_45_54_over_30000_lb", "none"
L, M, H, S, NT = "low", "moderate", "high", "severe", "no_travel"

rows: list[dict] = []


def add(case_id, level, rule=NONE, wind=0, rain=0, snow=0, lb=0):
    rows.append(
        {
            "id": case_id,
            "wind_mph": float(wind),
            "rain_in_hr": float(rain),
            "snow_in_hr": float(snow),
            "weight_lb": lb,
            "level": level,
            "load_rule": rule,
        }
    )


# Table A: bands on the bounds, load 0.
for mph, lvl in [(0, L), (24, L), (25, M), (34, M), (35, H), (44, H), (45, S), (54, S), (55, NT), (120, NT)]:
    add(f"A-wind-{mph}", lvl, wind=mph)
for v, lvl in [("0.00", L), ("0.09", L), ("0.10", M), ("0.24", M), ("0.25", H), ("0.49", H), ("0.50", S),
               ("0.99", S), ("1.00", S), ("1.01", NT), ("5.00", NT)]:  # fmt: skip
    add(f"A-rain-{v}", lvl, rain=D(v))
for v, lvl in [("0.00", L), ("0.49", L), ("0.50", M), ("0.99", M), ("1.00", H), ("1.99", H), ("2.00", S),
               ("2.99", S), ("3.00", S), ("3.01", NT), ("10.00", NT)]:  # fmt: skip
    add(f"A-snow-{v}", lvl, snow=D(v))

# Table B: provider precision (exact converted values).
KM = D("1.609344")
for kmh, lvl in [("40.2", L), ("40.3", M), ("56.3", M), ("56.4", H), ("72.4", H), ("72.5", S), ("88.5", S),
                 ("88.6", NT)]:  # fmt: skip
    add(f"B-wind-{kmh}kmh", lvl, wind=D(kmh) / KM)
for v, lvl in [("24.5", L), ("24.99", L), ("25.0", M), ("34.5", M), ("34.99", M), ("35.0", H), ("44.5", H),
               ("44.99", H), ("45.0", S), ("54.5", S), ("54.99", S), ("55.0", NT)]:  # fmt: skip
    add(f"B-wind-{v}mph", lvl, wind=D(v))
for mm, lvl in [("2.5", L), ("2.6", M), ("6.3", M), ("6.4", H), ("12.6", H), ("12.7", S), ("25.4", S),
                ("25.5", NT)]:  # fmt: skip
    add(f"B-rain-{mm}mm", lvl, rain=D(mm) / D("25.4"))
add("B-rain-1.3+1.2mm", L, rain=(D("1.3") + D("1.2")) / D("25.4"))
for v, lvl in [("0.094", L), ("0.095", L), ("0.244", M), ("0.245", M), ("0.494", H), ("0.495", H),
               ("1.004", NT), ("1.005", NT)]:  # fmt: skip
    add(f"B-rain-{v}", lvl, rain=D(v))
for cm, lvl in [("1.26", L), ("1.27", M), ("2.53", M), ("2.54", H), ("5.07", H), ("5.08", S), ("7.62", S),
                ("7.63", NT)]:  # fmt: skip
    add(f"B-snow-{cm}cm", lvl, snow=D(cm) / D("2.54"))
for v, lvl in [("0.494", L), ("0.495", L), ("0.994", M), ("0.995", M), ("1.994", H), ("1.995", H),
               ("3.004", NT), ("3.005", NT)]:  # fmt: skip
    add(f"B-snow-{v}", lvl, snow=D(v))

# Load matrix (wind x weight) and extremes.
MATRIX = {
    24: (L, L, L, L, NONE, NONE, NONE, NONE),
    25: (M, M, M, M, NONE, NONE, NONE, NONE),
    34: (M, M, M, M, NONE, NONE, NONE, NONE),
    35: (H, H, H, S, NONE, NONE, NONE, R35),
    44: (H, H, H, S, NONE, NONE, NONE, R35),
    45: (S, NT, NT, NT, NONE, R45, R45, R45),
    54: (S, NT, NT, NT, NONE, R45, R45, R45),
    55: (NT, NT, NT, NT, NONE, NONE, NONE, NONE),
}
for mph, row in MATRIX.items():
    for i, lb in enumerate((30_000, 30_001, 40_000, 40_001)):
        add(f"load-{mph}mph-{lb}lb", row[i], row[4 + i], wind=mph, lb=lb)
for mph, lb, lvl, rule in [(40, 0, H, NONE), (40, 150_000, S, R35), (50, 0, S, NONE), (50, 150_000, NT, R45),
                           (60, 0, NT, NONE), (60, 150_000, NT, NONE)]:  # fmt: skip
    add(f"load-{mph}mph-{lb}lb", lvl, rule, wind=mph, lb=lb)
add("load-44.99mph-35000lb", H, wind=D("44.99"), lb=35_000)
add("load-45.00mph-35000lb", NT, R45, wind=D("45.00"), lb=35_000)
add("load-wind10-rain0.30-150000lb", H, rain=D("0.30"), wind=10, lb=150_000)
add("combo-wind40-45000lb-snow2.5", S, R35, wind=40, snow=D("2.5"), lb=45_000)


# Seeded random cases, with an independent oracle (plain if-chains).
def oracle(w: D, r: D, s: D, lb: int) -> tuple[str, str]:
    if w < 25:
        wl = 0
    elif w < 35:
        wl = 1
    elif w < 45:
        wl = 2
    elif w < 55:
        wl = 3
    else:
        wl = 4
    rule = NONE
    if 45 <= w < 55 and lb > 30_000:
        wl, rule = 4, R45
    elif 35 <= w < 45 and lb > 40_000:
        wl, rule = 3, R35
    rl = 4 if r > 1 else 3 if r >= D("0.5") else 2 if r >= D("0.25") else 1 if r >= D("0.1") else 0
    sl = 4 if s > 3 else 3 if s >= 2 else 2 if s >= 1 else 1 if s >= D("0.5") else 0
    return (L, M, H, S, NT)[max(wl, rl, sl)], rule


rng = random.Random(20261210)
for n in range(1, 21):
    w = D(str(round(rng.uniform(0, 70), 3)))
    r = D(str(round(rng.choice([0, rng.uniform(0, 1.5)]), 4)))
    s = D(str(round(rng.choice([0, rng.uniform(0, 4)]), 4)))
    lb = rng.choice([0, 20_000, 30_000, 30_001, 38_000, 40_000, 40_001, 80_000, 150_000])
    level, rule = oracle(w, r, s, lb)
    add(f"random-{n:02d}", level, rule, wind=w, rain=r, snow=s, lb=lb)

doc = {
    "description": "Risk classification cases. Values are exact (converted) mph and in/hr.",
    "cases": rows,
}
OUT.write_text(json.dumps(doc, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
print(f"{len(rows)} cases -> {OUT}")
