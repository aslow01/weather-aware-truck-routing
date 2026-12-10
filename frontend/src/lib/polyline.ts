export type LatLon = [number, number];

/** Decode a Google encoded polyline (precision 5) into `[lat, lon]` pairs. */
export function decodePolyline(encoded: string): LatLon[] {
  const out: LatLon[] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  const readValue = (): number => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length + 1);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    lat += readValue();
    lon += readValue();
    out.push([lat / 1e5, lon / 1e5]);
  }
  return out;
}

const EARTH_RADIUS_MI = 3958.7613;
const toRad = (d: number) => (d * Math.PI) / 180;

export function haversineMi(a: LatLon, b: LatLon): number {
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_MI * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface DecodedRoute {
  points: LatLon[];
  /** Cumulative miles at each vertex, scaled so the last equals the route's `distance_mi`. */
  cumMiles: number[];
}

/** Decode once per plan and keep cumulative miles for labels and the truck. */
export function prepareGeometry(encoded: string, distanceMi: number): DecodedRoute {
  const points = decodePolyline(encoded);
  const cum: number[] = [0];
  for (let i = 1; i < points.length; i++) cum.push((cum[i - 1] as number) + haversineMi(points[i - 1] as LatLon, points[i] as LatLon));
  const raw = cum[cum.length - 1] ?? 0;
  const k = raw > 0 ? distanceMi / raw : 1;
  return { points, cumMiles: cum.map((m) => m * k) };
}

/** Position at `mile` along the route (binary search + linear interpolation). */
export function positionAtMile(route: DecodedRoute, mile: number): LatLon {
  const { points, cumMiles } = route;
  const last = points.length - 1;
  if (last < 0) return [0, 0];
  if (mile <= 0) return points[0] as LatLon;
  if (mile >= (cumMiles[last] as number)) return points[last] as LatLon;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((cumMiles[mid] as number) <= mile) lo = mid;
    else hi = mid;
  }
  const a = points[lo] as LatLon;
  const b = points[hi] as LatLon;
  const span = (cumMiles[hi] as number) - (cumMiles[lo] as number);
  const f = span > 0 ? (mile - (cumMiles[lo] as number)) / span : 0;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

/** The vertex nearest to `fraction` of the route length (map labels sit at 40 / 50 / 60 %). */
export function vertexAtFraction(route: DecodedRoute, fraction: number): LatLon {
  const total = route.cumMiles[route.cumMiles.length - 1] ?? 0;
  const target = total * fraction;
  let best = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < route.cumMiles.length; i++) {
    const d = Math.abs((route.cumMiles[i] as number) - target);
    if (d < bestDiff) {
      best = i;
      bestDiff = d;
    }
  }
  return route.points[best] ?? [0, 0];
}
