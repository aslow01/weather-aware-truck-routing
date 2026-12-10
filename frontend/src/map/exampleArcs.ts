/**
 * Preview arcs of the example trips, drawn on the empty map. Decorative: the coordinates are a small static table,
 * and an example that is not in it simply gets no arc (live mode may change the examples).
 */
export type LatLng = [number, number];

export const EXAMPLE_PLACES: Readonly<Record<string, LatLng>> = {
  "Denver, CO": [39.7392, -104.9903],
  "Salt Lake City, UT": [40.7608, -111.891],
  "Chicago, IL": [41.8781, -87.6298],
  "Minneapolis, MN": [44.9778, -93.265],
};

/** Quadratic Bezier from `a` to `b`, its control point pushed `bend` of the segment length to the north. */
export function arcPoints(a: LatLng, b: LatLng, samples = 32, bend = 0.18): LatLng[] {
  const dLat = b[0] - a[0];
  const dLon = b[1] - a[1];
  const len = Math.hypot(dLat, dLon);
  // The unit perpendicular (-dLon, dLat) / len, flipped when it points south.
  let pLat = len ? -dLon / len : 0;
  let pLon = len ? dLat / len : 0;
  if (pLat < 0 || (pLat === 0 && pLon < 0)) {
    pLat = -pLat;
    pLon = -pLon;
  }
  const control: LatLng = [(a[0] + b[0]) / 2 + pLat * len * bend, (a[1] + b[1]) / 2 + pLon * len * bend];
  const out: LatLng[] = [];
  for (let i = 0; i < samples; i++) {
    const t = i / (samples - 1);
    const u = 1 - t;
    out.push([u * u * a[0] + 2 * u * t * control[0] + t * t * b[0], u * u * a[1] + 2 * u * t * control[1] + t * t * b[1]]);
  }
  return out;
}

export interface ExampleArc {
  from: LatLng;
  to: LatLng;
  points: LatLng[];
}

export function exampleArc(origin: string, destination: string): ExampleArc | null {
  const from = EXAMPLE_PLACES[origin];
  const to = EXAMPLE_PLACES[destination];
  if (!from || !to) return null;
  return { from, to, points: arcPoints(from, to) };
}
