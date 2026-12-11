import L from "leaflet";
import type { PlanProgress } from "../lib/planProgress";
import { prepareGeometry } from "../lib/polyline";
import { DOT_RING, DOT_STROKE, DOT_STROKE_WIDTH, LEVEL_INFO, dotRadius } from "../lib/risk";
import type { Insets } from "./mapController";
import { COLOR_OTHER_SELECTED, routeStyle } from "./routeStyle";

/**
 * What the map shows while a plan is still being built: the two places, then the routes as plain lines, then each
 * route's checkpoints as the weather for it arrives. It lives in its own layer group, apart from the plan's layers, and
 * is removed the moment the plan (or an error) replaces it.
 */
interface Drawn {
  group: L.LayerGroup;
  /** What the view was last fitted to: the view moves when this changes, not for every checkpoint that arrives. */
  fitKey: string;
}
const drawn = new WeakMap<L.Map, Drawn>();

function pin(kind: "origin" | "destination", at: L.LatLngTuple): L.Marker {
  const wrap = document.createElement("div");
  wrap.className = `pin pin--${kind}`;
  return L.marker(at, {
    icon: L.divIcon({ className: "pin-icon", html: wrap, iconSize: [18, 18], iconAnchor: [9, 9] }),
    interactive: false,
    keyboard: false,
  });
}

export function clearProvisional(map: L.Map): void {
  drawn.get(map)?.group.remove();
  drawn.delete(map);
}

/** Draw what is known (or nothing, for `null`). Cheap enough to call on every event. */
export function syncProvisional(map: L.Map, progress: PlanProgress | null, insets: Insets, reducedMotion: boolean): void {
  if (!progress || (!progress.origin && !progress.preview && progress.routes.length === 0)) {
    clearProvisional(map);
    return;
  }
  const previous = drawn.get(map);
  previous?.group.remove();
  const group = L.layerGroup().addTo(map);
  const bounds: L.LatLngTuple[] = [];
  const common: L.PolylineOptions = { lineCap: "round", lineJoin: "round", interactive: false, smoothFactor: 1 };

  progress.routes.forEach((route, i) => {
    let points: L.LatLngTuple[];
    try {
      points = prepareGeometry(route.geometry, route.distance_mi).points as L.LatLngTuple[];
    } catch {
      return; // a geometry that cannot be read is left out; the plan will say what it has
    }
    if (points.length < 2) return;
    const style = routeStyle({ id: route.id, recommended: false, selected: false, otherIndex: Math.min(i, 1) });
    L.polyline(points, { ...common, color: style.casing.color, weight: style.casing.weight, opacity: style.casing.opacity }).addTo(group);
    L.polyline(points, { ...common, color: style.color, weight: style.weight, opacity: style.opacity, dashArray: style.dashArray ?? undefined }).addTo(group);
    bounds.push(...points);
    const first = i === 0;
    if (first) {
      group.addLayer(pin("origin", points[0] as L.LatLngTuple));
      group.addLayer(pin("destination", points[points.length - 1] as L.LatLngTuple));
    }
    for (const cp of progress.weather[route.id] ?? []) {
      L.circleMarker([cp.lat, cp.lon], { interactive: false, radius: dotRadius(cp.level, false) + DOT_RING.offset, fill: false, color: DOT_RING.color, weight: DOT_RING.weight, opacity: DOT_RING.opacity }).addTo(group);
      L.circleMarker([cp.lat, cp.lon], {
        interactive: false,
        radius: dotRadius(cp.level, false),
        fillColor: LEVEL_INFO[cp.level].fill,
        fillOpacity: 1,
        color: DOT_STROKE,
        weight: DOT_STROKE_WIDTH,
        opacity: 1,
      }).addTo(group);
    }
  });

  // The first route the router found, while it looks for the others: a plain ink line.
  if (progress.routes.length === 0 && progress.preview) {
    try {
      const points = prepareGeometry(progress.preview.geometry, progress.preview.distance_mi).points as L.LatLngTuple[];
      if (points.length > 1) {
        L.polyline(points, { ...common, color: "#FFFFFF", weight: 9, opacity: 1 }).addTo(group);
        L.polyline(points, { ...common, color: COLOR_OTHER_SELECTED, weight: 5, opacity: 0.9 }).addTo(group);
        bounds.push(...points);
      }
    } catch {
      /* unreadable geometry: the places still frame the map */
    }
  }

  // Before the routes, the two places are the pins (and, until a route exists, all there is to frame).
  if (progress.routes.length === 0 && progress.origin && progress.destination) {
    const o: L.LatLngTuple = [progress.origin.lat, progress.origin.lon];
    const d: L.LatLngTuple = [progress.destination.lat, progress.destination.lon];
    group.addLayer(pin("origin", o));
    group.addLayer(pin("destination", d));
    bounds.push(o, d);
  }

  const fitKey = `${progress.routes.map((r) => r.id).join("")}|${progress.preview ? "p" : ""}|${progress.origin?.lat ?? ""},${progress.origin?.lon ?? ""}`;
  if (bounds.length > 0 && previous?.fitKey !== fitKey) {
    map.invalidateSize({ pan: false });
    map.fitBounds(L.latLngBounds(bounds), {
      paddingTopLeft: L.point(insets.topLeft[0], insets.topLeft[1]),
      paddingBottomRight: L.point(insets.bottomRight[0], insets.bottomRight[1]),
      animate: !reducedMotion,
      maxZoom: 12,
    });
  }
  drawn.set(map, { group, fitKey });
}
