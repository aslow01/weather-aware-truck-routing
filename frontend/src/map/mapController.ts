import L from "leaflet";
import type { Checkpoint, PlanResponse, RouteId, RouteOption, StopKind, StopPlace } from "../api/types";
import { t } from "../i18n";
import type { HeatLayer } from "../lib/heatColor";
import { formatMileMarker, formatRouteLabelParts } from "../lib/format";
import { passTitle } from "../lib/roads";
import { type DecodedRoute, positionAtMile, prepareGeometry, vertexAtFraction } from "../lib/polyline";
import { placeLine } from "../lib/stopPlaces";
import { stopTitle, stopWhen } from "../lib/stops";
import { zoneAbbr } from "../lib/time";
import { DOT_RING, DOT_STROKE, DOT_STROKE_WIDTH, LEVEL_INFO, dotRadius, levelLabel } from "../lib/risk";
import type { ExampleTrip } from "../api/types";
import { exampleArc } from "./exampleArcs";
import { createHeatmapLayer, type HeatmapLayerHandle } from "./heatmapLayer";
import type { PreparedHeatmap } from "./heatRaster";
import { buildPopupModel, dotTooltipText, renderPopup } from "./popup";
import { layoutLabels, type LabelRequest, type Rect } from "./labelLayout";
import { labelFraction, routeStyle } from "./routeStyle";
import { truckState } from "./truck";

/** Imperative handle of the map. Every method is cheap and idempotent. */
export interface MapHandle {
  setPlan(plan: PlanResponse | null, selectedId: RouteId | null): void;
  selectRoute(id: RouteId): void;
  previewRoute(id: RouteId | null): void;
  openCheckpoint(routeId: RouteId, index: number, returnFocus: HTMLElement | null): void;
  fitRoutes(): void;
  setHeatmap(prepared: PreparedHeatmap | null): void;
  setHeatmapFrame(layer: HeatLayer, hour: number): void;
  setHeatmapVisible(visible: boolean): void;
  setTruckTime(utcMs: number | null): void;
  setExamples(examples: readonly ExampleTrip[]): void;
  highlightExample(label: string | null): void;
  /** Truck stops found around the selected route's rests and breaks (drawn from zoom 9). */
  setPlaces(places: readonly StopPlace[]): void;
  focusPlace(lat: number, lon: number): void;
  /** The language changed: rewrite every text the map holds (labels, tooltips, control titles) without moving it. */
  relabel(attributionHtml: string): void;
}

export interface Insets {
  /** `[x, y]` pixels kept free at the top-left (legend) and bottom-right (dock) when fitting and panning. */
  topLeft: [number, number];
  bottomRight: [number, number];
}

export interface MapOptions {
  tileUrl: string;
  /** Labels-only tiles for a pane above the heatmap; empty string for none. */
  labelsUrl: string;
  attributionHtml: string;
  reducedMotion: boolean;
  getInsets(): Insets;
  onRouteClick(id: RouteId): void;
  onCheckpointOpened(routeId: RouteId, index: number): void;
  onPopupClosed(): void;
}

const US_CENTER: L.LatLngTuple = [39.5, -98.35];
const US_ZOOM = 4;
/** The empty map frames the continental US, not Central America. */
const US_BOUNDS = L.latLngBounds([24.5, -124.8], [49.4, -66.9]);
const CHECKPOINT_PANE = "checkpoints";
const LABELS_PANE = "labels";
/** Other spots along a route to try for its label, after its own preferred one. */
const LABEL_FRACTIONS = [0.5, 0.3, 0.7, 0.2, 0.8, 0.4, 0.6, 0.1, 0.9] as const;

interface Entry {
  route: RouteOption;
  geom: DecodedRoute;
  halo: L.Polyline;
  casing: L.Polyline;
  line: L.Polyline;
  hit: L.Polyline;
  label: L.Marker;
  dots: L.CircleMarker[];
  rings: L.CircleMarker[];
}

interface ArcEntry {
  key: string;
  line: L.Polyline;
  ends: L.CircleMarker[];
  label: L.Marker;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const ICON_PATHS = {
  destination: "M8 20V5 M8 5h9l-2 3.5 2 3.5H8",
  truck: "M3 7h11v9H3z M14 10h4l3 3v3h-7z M7 18m-1.6 0a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0 M17 18m-1.6 0a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0",
  break_30min: "M5 9h11v5a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4V9z M16 10.5h1.5a2 2 0 0 1 0 4H16",
  pass: "m3 19 6.5-11 3.5 5.5L15 11l6 8z",
  rest_10h: "M3 19V6 M3 15h18v4 M21 15v-2.5A2.5 2.5 0 0 0 18.5 10H11v5 M7 11.5m-1.5 0a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0",
} as const;

function glyph(d: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

/** Solid pins: a ringed dot for the origin, a square for the destination, a truck that moves with the slider. */
function pinIcon(kind: "origin" | "destination" | "truck"): L.DivIcon {
  const wrap = el("div", `pin pin--${kind}`);
  // Origin is a ring and destination a square, the same pair as the itinerary in the form; only the truck carries a glyph.
  if (kind === "truck") wrap.append(glyph(ICON_PATHS.truck));
  const size = kind === "origin" ? 18 : kind === "destination" ? 18 : 32;
  return L.divIcon({ className: "pin-icon", html: wrap, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
}

/** A small ink mountain on a white tile, drawn above the checkpoint it belongs to (the tile never covers the dot). */
function passIcon(): L.DivIcon {
  const wrap = el("div", "pin pin--pass");
  wrap.append(glyph(ICON_PATHS.pass));
  return L.divIcon({ className: "pin-icon", html: wrap, iconSize: [22, 22], iconAnchor: [11, 30] });
}

function stopIcon(kind: "break_30min" | "rest_10h"): L.DivIcon {
  const wrap = el("div", `pin pin--stop pin--${kind}`);
  wrap.append(glyph(ICON_PATHS[kind]));
  return L.divIcon({ className: "pin-icon", html: wrap, iconSize: [22, 22], iconAnchor: [11, 11] });
}

const POI_MIN_ZOOM = 9;
const POI_GLYPHS: Record<StopKind, string> = {
  truck_stop: ICON_PATHS.truck,
  service_area: ICON_PATHS.truck,
  rest_area: ICON_PATHS.rest_10h,
  fuel: "M5 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16 M3 21h14 M7 8h6 M15 9h2a2 2 0 0 1 2 2v6a1.5 1.5 0 0 0 3 0V9l-3-3",
  parking: "M9 17V7h4a3 3 0 0 1 0 6H9",
};

/** A square pin (a place; a circle is an event): the glyph says what kind of place it is. */
function poiIcon(kind: StopKind): L.DivIcon {
  const wrap = el("div", `pin pin--poi pin--poi-${kind}`);
  wrap.append(glyph(POI_GLYPHS[kind]));
  return L.divIcon({ className: "pin-icon", html: wrap, iconSize: [20, 20], iconAnchor: [10, 10] });
}

const ZOOM_IN_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const ZOOM_OUT_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path d="M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

export class MapController implements MapHandle {
  readonly map: L.Map;
  private readonly container: HTMLElement;
  private readonly opts: MapOptions;
  private readonly heat: HeatmapLayerHandle;
  private readonly dotRenderer: L.Canvas;
  private readonly popup: L.Popup;
  private readonly finePointer: boolean;
  private entries = new Map<RouteId, Entry>();
  private markers: L.Marker[] = [];
  private stopMarkers: L.Marker[] = [];
  private passMarkers: L.Marker[] = [];
  private placeMarkers: L.Marker[] = [];
  private truck: L.Marker | null = null;
  private plan: PlanResponse | null = null;
  private selectedId: RouteId | null = null;
  private previewId: RouteId | null = null;
  private popupReturn: HTMLElement | null = null;
  private swappingPopup = false;
  private attribution!: L.Control.Attribution;
  private attributionHtml = "";
  private truckMs: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private arcs: ArcEntry[] = [];
  private litExample: string | null = null;
  /** True until the empty map has been framed with a real size, or the user moves it. */
  private emptyFitPending = true;
  /** False once the person drags the map: the empty framing is theirs from then on. */
  private emptyFitUntouched = true;
  private drawToken = 0;

  constructor(container: HTMLElement, opts: MapOptions) {
    this.container = container;
    this.opts = opts;
    const reduced = opts.reducedMotion;
    this.finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    this.map = L.map(container, {
      center: US_CENTER,
      zoom: US_ZOOM,
      zoomControl: false,
      attributionControl: false,
      keyboard: true,
      zoomSnap: 0.5,
      zoomAnimation: !reduced,
      fadeAnimation: !reduced,
      markerZoomAnimation: !reduced,
      worldCopyJump: false,
      maxBounds: L.latLngBounds([-85, -190], [85, -20]).pad(0.5),
      minZoom: 3,
    });
    // Frame the continental US before any tile layer exists, so tiles load once, at the right zoom.
    this.fitEmpty(false);
    container.setAttribute("role", "region");
    container.setAttribute("aria-label", t("map.label"));
    container.dataset["markerCount"] = "0";
    container.dataset["routeCount"] = "0";

    const tileOptions = { maxZoom: 19, attribution: "", crossOrigin: false, subdomains: "abcd" } as const;
    L.tileLayer(opts.tileUrl, tileOptions).addTo(this.map);
    // City names above the heatmap, below the routes.
    const labels = this.map.createPane(LABELS_PANE);
    labels.style.zIndex = "380";
    labels.style.pointerEvents = "none";
    if (opts.labelsUrl) L.tileLayer(opts.labelsUrl, { ...tileOptions, pane: LABELS_PANE }).addTo(this.map);
    this.attribution = L.control.attribution({ position: "bottomright", prefix: false }).addAttribution(opts.attributionHtml).addTo(this.map);
    this.attributionHtml = opts.attributionHtml;
    L.control.zoom({ position: "topright", zoomInTitle: t("map.zoomIn"), zoomOutTitle: t("map.zoomOut"), zoomInText: ZOOM_IN_SVG, zoomOutText: ZOOM_OUT_SVG }).addTo(this.map);
    this.addFitControl();

    this.map.createPane(CHECKPOINT_PANE).style.zIndex = "450";
    this.dotRenderer = L.canvas({ pane: CHECKPOINT_PANE, padding: 0.5, tolerance: this.finePointer ? 4 : 10 });
    this.map.addLayer(this.dotRenderer);

    this.heat = createHeatmapLayer(this.map);

    this.popup = L.popup({
      maxWidth: 300,
      minWidth: 240,
      className: "cp-leaflet-popup",
      closeButton: true,
      autoPan: true,
      autoPanPadding: L.point(16, 16),
      keepInView: false,
    });
    this.map.on("popupclose", (e: L.PopupEvent) => this.onPopupClose(e.popup));
    // Labels sit at pixel spots that depend on the zoom: lay them out again whenever the view settles.
    this.map.on("moveend", () => this.layoutLabels());
    this.map.on("zoom zoomend moveend", () => this.syncPlaceZoom());
    this.map.on("dragstart", () => {
      this.emptyFitPending = false;
      this.emptyFitUntouched = false;
    });

    if (reduced) {
      const orig = this.map.panBy.bind(this.map);
      this.map.panBy = (offset, options) => orig(offset, { ...options, animate: false });
    }

    if (typeof ResizeObserver !== "undefined") {
      let frame = 0;
      this.resizeObserver = new ResizeObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          this.map.invalidateSize({ pan: false });
          if (this.emptyFitPending && !this.plan) this.fitEmpty(false);
          this.layoutLabels();
        });
      });
      this.resizeObserver.observe(container);
    }
  }

  /* ---------------- controls ---------------- */

  private addFitControl(): void {
    const Fit = L.Control.extend({
      onAdd: () => {
        const bar = el("div", "leaflet-bar leaflet-control map-fit");
        const btn = el("button", "map-fit__btn");
        btn.type = "button";
        btn.setAttribute("title", t("map.fit"));
        btn.setAttribute("aria-label", t("map.fit"));
        const icon = document.createElementNS(SVG_NS, "svg");
        icon.setAttribute("viewBox", "0 0 24 24");
        icon.setAttribute("aria-hidden", "true");
        const p = document.createElementNS(SVG_NS, "path");
        p.setAttribute("d", "M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5");
        p.setAttribute("fill", "none");
        p.setAttribute("stroke", "currentColor");
        p.setAttribute("stroke-width", "2");
        p.setAttribute("stroke-linecap", "round");
        icon.append(p);
        btn.prepend(icon);
        L.DomEvent.disableClickPropagation(bar);
        L.DomEvent.on(btn, "click", () => this.fitRoutes());
        bar.append(btn);
        return bar;
      },
    });
    new Fit({ position: "topright" }).addTo(this.map);
  }

  /* ---------------- plan ---------------- */

  setPlan(plan: PlanResponse | null, selectedId: RouteId | null): void {
    this.clearPlan();
    this.plan = plan;
    this.selectedId = selectedId;
    this.previewId = null;
    if (!plan) {
      this.container.dataset["markerCount"] = "0";
      this.container.dataset["routeCount"] = "0";
      this.fitEmpty(false);
      this.showArcs(true);
      return;
    }
    this.showArcs(false);
    let markerCount = 0;
    const route0 = plan.routes[0];
    for (const route of plan.routes) {
      const entry = this.buildEntry(route, plan);
      this.entries.set(route.id, entry);
      markerCount += route.checkpoints.length;
    }
    if (route0) {
      const first = this.entries.get(route0.id);
      const g = first?.geom.points;
      if (g && g.length > 1) {
        this.addEndpoint("origin", g[0] as L.LatLngTuple);
        this.addEndpoint("destination", g[g.length - 1] as L.LatLngTuple);
      }
    }
    this.container.dataset["markerCount"] = String(markerCount);
    this.container.dataset["routeCount"] = String(plan.routes.length);
    this.applyStyles();
    this.fitRoutes();
    this.layoutLabels();
    if (this.truckMs !== null) this.setTruckTime(this.truckMs);
    this.drawRecommendedOnce();
  }

  /** Frame the continental US (the empty map). Falls back to a fixed view while the container has no size. */
  private fitEmpty(animate: boolean): void {
    const size = this.map.getSize();
    if (size.x <= 0 || size.y <= 0) {
      this.map.setView(US_CENTER, US_ZOOM, { animate: false });
      return;
    }
    this.emptyFitPending = false;
    // The empty map sells the example trips, not geography: frame the arcs when there are any, the continental US otherwise.
    const arcPoints = this.arcs.flatMap((a) => a.line.getLatLngs() as L.LatLng[]);
    const bounds = arcPoints.length > 0 ? L.latLngBounds(arcPoints) : US_BOUNDS;
    this.map.fitBounds(bounds, {
      paddingTopLeft: L.point(48, 48),
      paddingBottomRight: L.point(48, 64),
      animate: animate && !this.opts.reducedMotion,
      maxZoom: arcPoints.length > 0 ? 6 : undefined,
    });
  }

  /**
   * The one flourish: once per plan, after the map has framed the routes, the recommended line draws itself.
   * Everything else on the map stays still while it runs.
   */
  private drawRecommendedOnce(): void {
    if (this.opts.reducedMotion) return;
    const token = ++this.drawToken;
    const run = (): void => {
      if (token !== this.drawToken || !this.plan) return;
      const rec = this.entries.get(this.plan.recommendation.route_id);
      this.drawOn(rec?.line.getElement(), 700);
    };
    this.map.once("moveend", run);
    // A fit that does not move the view may not fire moveend: do not keep the listener forever.
    window.setTimeout(() => this.map.off("moveend", run), 1500);
  }

  /** Stroke draw-on through CSS classes and custom properties (CSSOM, allowed by the CSP). Cleans up after itself. */
  private drawOn(node: Element | undefined, ms: number): void {
    if (!node || this.opts.reducedMotion || !(node instanceof SVGPathElement)) return;
    const len = node.getTotalLength();
    if (!(len > 0)) return;
    node.style.setProperty("--len", String(len));
    node.style.setProperty("--draw-ms", `${ms}ms`);
    node.classList.add("route-draw");
    const done = (): void => {
      node.classList.remove("route-draw", "route-draw--go");
      node.style.removeProperty("--len");
      node.style.removeProperty("--draw-ms");
    };
    node.addEventListener("transitionend", done, { once: true });
    window.setTimeout(done, ms + 200);
    requestAnimationFrame(() => requestAnimationFrame(() => node.classList.add("route-draw--go")));
  }

  /* ---------------- example preview arcs (empty state) ---------------- */

  setExamples(examples: readonly ExampleTrip[]): void {
    this.clearArcs();
    for (const ex of examples) {
      const arc = exampleArc(ex.origin, ex.destination);
      if (!arc) continue;
      const line = L.polyline(arc.points, { interactive: false, color: "#0D1321", weight: 2.5, opacity: 0.6, dashArray: "1 6", lineCap: "round", className: "example-arc" });
      const origin = L.circleMarker(arc.from, { interactive: false, radius: 4, color: "#0D1321", weight: 2, fillColor: "#FFFFFF", fillOpacity: 1 });
      const dest = L.circleMarker(arc.to, { interactive: false, radius: 4, color: "#FFFFFF", weight: 1.5, fillColor: "#0D1321", fillOpacity: 1 });
      const text = el("div", "route-label route-label--example", ex.label);
      const label = L.marker(arc.points[Math.floor(arc.points.length / 2)] as L.LatLngTuple, {
        icon: L.divIcon({ className: "route-label-icon", html: text, iconSize: [0, 0] }),
        interactive: false,
        keyboard: false,
        pane: "tooltipPane",
      });
      this.arcs.push({ key: ex.label, line, ends: [origin, dest], label });
    }
    this.showArcs(this.plan === null);
    // The arcs decide the empty framing: reframe once they exist, unless the person already moved the map.
    if (this.plan === null && this.emptyFitUntouched) this.fitEmpty(false);
  }

  private clearArcs(): void {
    for (const a of this.arcs) {
      a.line.remove();
      for (const e of a.ends) e.remove();
      a.label.remove();
    }
    this.arcs = [];
  }

  private showArcs(on: boolean): void {
    for (const a of this.arcs) {
      for (const layer of [a.line, ...a.ends, a.label]) {
        if (on && !this.map.hasLayer(layer)) layer.addTo(this.map);
        else if (!on && this.map.hasLayer(layer)) layer.remove();
      }
      if (on) a.label.getElement()?.setAttribute("aria-hidden", "true");
    }
    if (on) this.styleArcs(false);
  }

  /** The arc of a hovered or running example is drawn solid in the accent color; the other one steps back. */
  highlightExample(label: string | null): void {
    const changed = this.litExample !== label;
    this.litExample = label;
    if (this.plan === null) this.styleArcs(changed && label !== null);
  }

  private styleArcs(animate: boolean): void {
    const lit = this.litExample;
    for (const a of this.arcs) {
      const on = lit === a.key;
      const dim = lit !== null && !on;
      a.line.setStyle(
        on
          ? { color: "#1D4ED8", weight: 3, opacity: 1, dashArray: undefined }
          : { color: "#0D1321", weight: 2.5, opacity: dim ? 0.25 : 0.6, dashArray: "1 6" },
      );
      for (const e of a.ends) e.setStyle({ opacity: dim ? 0.3 : 1, fillOpacity: dim ? 0.3 : 1 });
      const text = a.label.getElement()?.firstElementChild;
      text?.classList.toggle("route-label--dim", dim);
      text?.classList.toggle("route-label--recommended", on);
      if (on && animate) this.drawOn(a.line.getElement(), 500);
    }
  }

  private clearPlan(): void {
    this.map.closePopup();
    for (const e of this.entries.values()) {
      e.halo.remove();
      e.casing.remove();
      e.line.remove();
      e.hit.remove();
      e.label.remove();
      for (const d of e.dots) d.remove();
      for (const r of e.rings) r.remove();
    }
    this.entries.clear();
    for (const m of this.markers) m.remove();
    this.markers = [];
    this.clearStopMarkers();
    this.clearPassMarkers();
    this.clearPlaceMarkers();
    this.truck?.remove();
    this.truck = null;
  }

  private clearStopMarkers(): void {
    for (const m of this.stopMarkers) m.remove();
    this.stopMarkers = [];
  }

  private clearPassMarkers(): void {
    for (const m of this.passMarkers) m.remove();
    this.passMarkers = [];
  }

  /** The passes and summits of the selected route: a small mountain just above the checkpoint that stands on each. */
  private syncPassMarkers(): void {
    this.clearPassMarkers();
    const entry = this.selectedId ? this.entries.get(this.selectedId) : undefined;
    if (!entry) return;
    for (const h of entry.route.high_points ?? []) {
      const text = t("pass.marker", { id: entry.route.id, title: passTitle(h) });
      const marker = L.marker([h.lat, h.lon], { icon: passIcon(), keyboard: false, title: text, alt: "", pane: "markerPane", zIndexOffset: 250 }).addTo(this.map);
      marker.bindTooltip(el("span", "", passTitle(h)), { direction: "top", offset: [0, -24], className: "dot-tooltip" });
      marker.on("click", () => this.openCheckpoint(entry.route.id, h.checkpoint_index, null));
      this.passMarkers.push(marker);
    }
  }

  private clearPlaceMarkers(): void {
    for (const m of this.placeMarkers) m.remove();
    this.placeMarkers = [];
  }

  setPlaces(places: readonly StopPlace[]): void {
    this.clearPlaceMarkers();
    for (const p of places) {
      const text = placeLine(p);
      const marker = L.marker([p.lat, p.lon], { icon: poiIcon(p.kind), keyboard: false, title: text, alt: "", pane: "markerPane", zIndexOffset: 100 }).addTo(this.map);
      // OSM text from volunteers: an element, never an HTML string (Leaflet writes a string as markup).
      marker.bindTooltip(el("span", "", text), { direction: "top", offset: [0, -10], className: "dot-tooltip" });
      this.placeMarkers.push(marker);
    }
    this.syncPlaceZoom();
    this.container.dataset["placeCount"] = String(places.length);
  }

  focusPlace(lat: number, lon: number): void {
    const zoom = Math.max(this.map.getZoom(), 12);
    const center: L.LatLngTuple = [lat, lon];
    this.map.setView(center, zoom, { animate: false });
    // Leaflet drops a zoom asked for while the plan's own fit animation is still running: ask again when it ends.
    if (this.map.getZoom() !== zoom) this.map.once("zoomend", () => this.map.setView(center, zoom, { animate: false }));
  }

  /** Places show from zoom 9 up: in the overview they would only be noise on the route. */
  private syncPlaceZoom(): void {
    const zoom = this.map.getZoom();
    this.container.dataset["zoom"] = String(zoom);
    this.container.classList.toggle("map--poi-hidden", zoom < POI_MIN_ZOOM);
  }

  /** Rest and break stops of the selected route, where they fall along it. */
  private syncStopMarkers(): void {
    this.clearStopMarkers();
    const plan = this.plan;
    const entry = this.selectedId ? this.entries.get(this.selectedId) : undefined;
    if (!plan || !entry) return;
    const tz = plan.request.tz;
    const abbr = zoneAbbr(Date.parse(entry.route.departure_utc), tz);
    for (const stop of entry.route.stops) {
      const at = positionAtMile(entry.geom, stop.mile) as L.LatLngTuple;
      const text = `${stopTitle(stop)} · ${stopWhen(stop, tz, abbr)} · ${t("common.mile", { mile: formatMileMarker(stop.mile) })}`;
      const marker = L.marker(at, { icon: stopIcon(stop.kind), keyboard: false, title: text, alt: "", pane: "markerPane", zIndexOffset: 200 }).addTo(this.map);
      marker.bindTooltip(el("span", "", text), { direction: "top", offset: [0, -10], className: "dot-tooltip" });
      this.stopMarkers.push(marker);
    }
  }

  /** The id leads on its own, so a phone-wide map can show only the letter of the routes that are not the answer. */
  private fillRouteLabel(labelEl: HTMLElement, parts: { main: string; worst: string }): void {
    const cut = parts.main.indexOf(" · ");
    const rest = el("span", "route-label__rest");
    rest.append(el("span", "", parts.main.slice(cut)), el("span", "route-label__sep", " · "), el("br", "route-label__br"), el("span", "", parts.worst));
    labelEl.replaceChildren(el("span", "route-label__id", parts.main.slice(0, cut)), rest);
  }

  relabel(attributionHtml: string): void {
    if (attributionHtml !== this.attributionHtml) {
      this.attribution.removeAttribution(this.attributionHtml).addAttribution(attributionHtml);
      this.attributionHtml = attributionHtml;
    }
    this.container.setAttribute("aria-label", t("map.label"));
    const zoomIn = this.container.querySelector(".leaflet-control-zoom-in");
    const zoomOut = this.container.querySelector(".leaflet-control-zoom-out");
    zoomIn?.setAttribute("title", t("map.zoomIn"));
    zoomIn?.setAttribute("aria-label", t("map.zoomIn"));
    zoomOut?.setAttribute("title", t("map.zoomOut"));
    zoomOut?.setAttribute("aria-label", t("map.zoomOut"));
    const fit = this.container.querySelector(".map-fit__btn");
    fit?.setAttribute("title", t("map.fit"));
    fit?.setAttribute("aria-label", t("map.fit"));
    this.map.closePopup();
    for (const entry of this.entries.values()) {
      const r = entry.route;
      const parts = formatRouteLabelParts(r.id, r.recommended, r.distance_mi, r.duration_s, levelLabel(r.summary.max_level));
      const node = entry.label.getElement()?.firstElementChild;
      if (node instanceof HTMLElement) this.fillRouteLabel(node, parts);
    }
    this.syncStopMarkers();
    this.syncPassMarkers();
    this.syncPassMarkers();
    this.layoutLabels();
  }

  private addEndpoint(kind: "origin" | "destination", at: L.LatLngTuple): void {
    const m = L.marker(at, { icon: pinIcon(kind), interactive: false, keyboard: false, pane: "markerPane" }).addTo(this.map);
    this.markers.push(m);
  }

  private buildEntry(route: RouteOption, plan: PlanResponse): Entry {
    const geom = prepareGeometry(route.geometry, route.distance_mi);
    const latlngs = geom.points as L.LatLngTuple[];
    const common: L.PolylineOptions = { lineCap: "round", lineJoin: "round", interactive: false, smoothFactor: 1 };
    const halo = L.polyline(latlngs, { ...common, color: "#0D1321", weight: 14, opacity: 0, className: "route-halo" }).addTo(this.map);
    const casing = L.polyline(latlngs, { ...common, color: "#FFFFFF", weight: 10, className: "route-casing" }).addTo(this.map);
    const line = L.polyline(latlngs, { ...common, className: "route-line" }).addTo(this.map);
    const hit = L.polyline(latlngs, { ...common, interactive: true, color: "#000000", opacity: 0, weight: 16, className: "route-hit" }).addTo(this.map);
    line.getElement()?.setAttribute("data-route-id", route.id);
    hit.on("click", () => this.opts.onRouteClick(route.id));
    hit.on("mouseover", () => this.previewRoute(route.id));
    hit.on("mouseout", () => this.previewRoute(null));

    const worst = levelLabel(route.summary.max_level);
    const parts = formatRouteLabelParts(route.id, route.recommended, route.distance_mi, route.duration_s, worst);
    // One line on a wide map; on a narrow one the CSS breaks it before "worst ..." so it still fits (see .route-label__br).
    const labelEl = el("div", route.recommended ? "route-label route-label--recommended" : "route-label");
    this.fillRouteLabel(labelEl, parts);
    labelEl.dataset["route"] = route.id;
    const label = L.marker(vertexAtFraction(geom, labelFraction(route.id)) as L.LatLngTuple, {
      icon: L.divIcon({ className: "route-label-icon", html: labelEl, iconSize: [0, 0] }),
      interactive: false,
      keyboard: false,
      pane: "tooltipPane",
    }).addTo(this.map);
    label.getElement()?.setAttribute("aria-hidden", "true");

    const rings = route.checkpoints.map((cp) => this.buildRing(cp));
    const dots = route.checkpoints.map((cp) => this.buildDot(route, cp, plan));
    return { route, geom, halo, casing, line, hit, label, dots, rings };
  }

  /** The thin dark ring under a dot: drawn first, never interactive. */
  private buildRing(cp: Checkpoint): L.CircleMarker {
    return L.circleMarker([cp.lat, cp.lon], {
      renderer: this.dotRenderer,
      interactive: false,
      radius: dotRadius(cp.level, false) + DOT_RING.offset,
      fill: false,
      color: DOT_RING.color,
      weight: DOT_RING.weight,
      opacity: DOT_RING.opacity,
    }).addTo(this.map);
  }

  private buildDot(route: RouteOption, cp: Checkpoint, plan: PlanResponse): L.CircleMarker {
    const dot = L.circleMarker([cp.lat, cp.lon], {
      renderer: this.dotRenderer,
      radius: dotRadius(cp.level, false),
      fillColor: LEVEL_INFO[cp.level].fill,
      fillOpacity: 1,
      color: DOT_STROKE,
      weight: DOT_STROKE_WIDTH,
      opacity: 1,
      bubblingMouseEvents: false,
    }).addTo(this.map);
    dot.on("click", () => this.openCheckpoint(route.id, cp.index, null));
    if (this.finePointer) {
      dot.bindTooltip(() => el("span", "dot-tooltip__text", dotTooltipText(cp, plan.request.tz)), {
        direction: "top",
        offset: [0, -6],
        className: "dot-tooltip",
      });
    }
    return dot;
  }

  /* ---------------- styling ---------------- */

  selectRoute(id: RouteId): void {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.applyStyles();
    if (this.truckMs !== null) this.setTruckTime(this.truckMs);
  }

  previewRoute(id: RouteId | null): void {
    if (this.previewId === id) return;
    this.previewId = id;
    this.applyStyles();
  }

  private applyStyles(): void {
    const plan = this.plan;
    if (!plan) return;
    const recId = plan.recommendation.route_id;
    const others = plan.routes.filter((r) => r.id !== recId).map((r) => r.id).sort();
    const preview = this.previewId && this.previewId !== this.selectedId ? this.previewId : null;

    const order: RouteId[] = [];
    const ids = plan.routes.map((r) => r.id);
    for (const id of ids) if (id !== recId && id !== this.selectedId && id !== preview) order.push(id);
    if (ids.includes(recId) && recId !== this.selectedId && recId !== preview) order.push(recId);
    if (this.selectedId && ids.includes(this.selectedId) && this.selectedId !== preview) order.push(this.selectedId);
    if (preview) order.push(preview);

    for (const id of order) {
      const e = this.entries.get(id);
      if (!e) continue;
      const base = routeStyle({ id, recommended: id === recId, selected: id === this.selectedId, otherIndex: Math.max(0, others.indexOf(id)) });
      const isPreview = id === preview;
      const dim = preview !== null && !isPreview ? 0.5 : 1;
      const weight = base.weight + (isPreview ? 2 : 0);
      const grow = isPreview ? 2 : 0;
      e.line.setStyle({ color: base.color, weight, opacity: base.opacity * dim, dashArray: base.dashArray ?? undefined, lineCap: base.lineCap });
      e.casing.setStyle({ color: base.casing.color, weight: base.casing.weight + grow, opacity: base.casing.opacity * dim });
      e.halo.setStyle(base.halo ? { color: base.halo.color, weight: base.halo.weight + grow, opacity: base.halo.opacity * dim } : { opacity: 0 });
      e.halo.bringToFront();
      e.casing.bringToFront();
      e.line.bringToFront();
      const lab = e.label.getElement()?.firstElementChild;
      lab?.classList.toggle("route-label--selected", id === this.selectedId && id !== recId);
      lab?.classList.toggle("route-label--dim", preview !== null && !isPreview);
    }
    for (const id of order) this.entries.get(id)?.hit.bringToFront();
    this.restyleDots(order);
    this.syncStopMarkers();
    this.syncPassMarkers();
    this.layoutLabels();
  }

  /** Map controls as rectangles in container pixels: a label must not sit under them. */
  private controlRects(): Rect[] {
    const origin = this.container.getBoundingClientRect();
    return Array.from(this.container.querySelectorAll<HTMLElement>(".leaflet-control-container .leaflet-control")).map((c) => {
      const r = c.getBoundingClientRect();
      return { x0: r.left - origin.left, y0: r.top - origin.top, x1: r.right - origin.left, y1: r.bottom - origin.top };
    });
  }

  /** Stop pins as rectangles in container pixels (with a little air): a label must not hide them either. */
  private stopRects(): Rect[] {
    return this.stopMarkers.map((m) => {
      const p = this.map.latLngToContainerPoint(m.getLatLng());
      return { x0: p.x - 15, y0: p.y - 15, x1: p.x + 15, y1: p.y + 15 };
    });
  }

  /**
   * Put every route label on a spot along its own route where it is inside the map and does not cover
   * another label or a control. The recommended route is placed first, then the selected one.
   */
  private layoutLabels(): void {
    const plan = this.plan;
    if (!plan || this.entries.size === 0) return;
    const priority: RouteId[] = [plan.recommendation.route_id];
    if (this.selectedId) priority.push(this.selectedId);
    for (const r of plan.routes) priority.push(r.id);
    const order = [...new Set(priority)].filter((id) => this.entries.has(id));

    const spots = new Map<RouteId, L.LatLngTuple[]>();
    const requests: LabelRequest[] = [];
    for (const id of order) {
      const entry = this.entries.get(id);
      const node = entry?.label.getElement()?.firstElementChild as HTMLElement | null | undefined;
      if (!entry || !node) continue;
      const latlngs = [labelFraction(id), ...LABEL_FRACTIONS].map((f) => vertexAtFraction(entry.geom, f) as L.LatLngTuple);
      spots.set(id, latlngs);
      requests.push({
        id,
        w: node.offsetWidth,
        h: node.offsetHeight,
        candidates: latlngs.map((ll) => {
          const p = this.map.latLngToContainerPoint(ll);
          return { x: p.x, y: p.y };
        }),
      });
    }
    const size = this.map.getSize();
    const chosen = layoutLabels(requests, { w: size.x, h: size.y }, [...this.controlRects(), ...this.stopRects()]);
    for (const id of order) {
      const entry = this.entries.get(id);
      const node = entry?.label.getElement()?.firstElementChild as HTMLElement | null | undefined;
      const index = chosen.get(id);
      if (!entry || !node) continue;
      node.style.visibility = index === null || index === undefined ? "hidden" : "visible";
      const at = index === null || index === undefined ? undefined : spots.get(id)?.[index];
      if (at) entry.label.setLatLng(at);
    }
  }

  private restyleDots(order: RouteId[]): void {
    const sel = this.selectedId;
    for (const id of order) {
      const e = this.entries.get(id);
      if (!e) continue;
      const selected = id === sel;
      const sorted = e.route.checkpoints
        .map((cp, i) => ({ cp, dot: e.dots[i] as L.CircleMarker, ring: e.rings[i] as L.CircleMarker }))
        .sort((a, b) => a.cp.score - b.cp.score);
      for (const { cp, dot, ring } of sorted) {
        const r = dotRadius(cp.level, selected);
        ring.setStyle({ opacity: selected ? DOT_RING.opacity : DOT_RING.opacity * 0.75 });
        ring.setRadius(r + DOT_RING.offset);
        dot.setStyle({ opacity: selected ? 1 : 0.75, fillOpacity: selected ? 1 : 0.75 });
        dot.setRadius(r);
        ring.bringToFront();
        dot.bringToFront();
      }
    }
  }

  /* ---------------- view ---------------- */

  fitRoutes(): void {
    const all: L.LatLngTuple[] = [];
    for (const e of this.entries.values()) all.push(...(e.geom.points as L.LatLngTuple[]));
    if (all.length === 0) {
      this.fitEmpty(true);
      return;
    }
    const i = this.opts.getInsets();
    this.map.invalidateSize({ pan: false });
    this.map.fitBounds(L.latLngBounds(all), {
      paddingTopLeft: L.point(i.topLeft[0], i.topLeft[1]),
      paddingBottomRight: L.point(i.bottomRight[0], i.bottomRight[1]),
      animate: !this.opts.reducedMotion,
      maxZoom: 12,
    });
  }

  /* ---------------- popup ---------------- */

  openCheckpoint(routeId: RouteId, index: number, returnFocus: HTMLElement | null): void {
    const plan = this.plan;
    const entry = this.entries.get(routeId);
    const cp = entry?.route.checkpoints[index];
    if (!plan || !entry || !cp) return;
    this.swappingPopup = this.map.hasLayer(this.popup);
    this.popupReturn = returnFocus;
    const model = buildPopupModel(entry.route, cp, plan.request.tz, plan.request.weight_lb);
    const content = renderPopup(model);
    const i = this.opts.getInsets();
    this.popup.options.autoPanPaddingTopLeft = L.point(16, 16 + i.topLeft[1]);
    // Keep the popup clear of the zoom and fit controls (top right), which would otherwise hide its close button.
    const controls = this.container.querySelector<HTMLElement>(".leaflet-top.leaflet-right");
    const controlsWidth = controls ? controls.offsetWidth + 20 : 16;
    const padRight = Math.max(16, controlsWidth);
    this.popup.options.autoPanPaddingBottomRight = L.point(padRight, Math.max(16, i.bottomRight[1]));
    // On a narrow map the popup must fit between the left margin and the controls, or panning cannot clear them.
    const room = this.map.getSize().x - 16 - padRight;
    this.popup.options.maxWidth = Math.max(200, Math.min(300, room));
    this.popup.options.minWidth = Math.min(240, this.popup.options.maxWidth);
    this.popup.setLatLng([cp.lat, cp.lon]).setContent(content);
    this.map.openPopup(this.popup);
    this.swappingPopup = false;
    const root = this.popup.getElement();
    // Leaflet only hears the keyboard while the map container itself has focus; the popup has its own Esc.
    root?.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        this.map.closePopup();
      }
    });
    const close = root?.querySelector<HTMLElement>(".leaflet-popup-close-button");
    if (close) {
      close.setAttribute("aria-label", t("common.close"));
      close.setAttribute("title", t("common.close"));
      close.textContent = "";
      const x = document.createElementNS(SVG_NS, "svg");
      x.setAttribute("viewBox", "0 0 24 24");
      x.setAttribute("aria-hidden", "true");
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", "M6 6l12 12M18 6L6 18");
      p.setAttribute("stroke", "currentColor");
      p.setAttribute("stroke-width", "2");
      p.setAttribute("stroke-linecap", "round");
      x.append(p);
      close.append(x);
      close.focus({ preventScroll: true });
    }
    this.opts.onCheckpointOpened(routeId, index);
  }

  private onPopupClose(popup: L.Popup): void {
    if (popup !== this.popup || this.swappingPopup) return;
    const target = this.popupReturn && document.contains(this.popupReturn) ? this.popupReturn : this.container;
    this.popupReturn = null;
    this.opts.onPopupClosed();
    // Return focus only when the popup was closed from the keyboard or its own button.
    if (document.activeElement === document.body || this.container.contains(document.activeElement) || document.activeElement === null) {
      target.focus({ preventScroll: false });
    }
  }

  /* ---------------- heatmap and truck ---------------- */

  setHeatmap(prepared: PreparedHeatmap | null): void {
    this.heat.setPrepared(prepared);
  }
  setHeatmapFrame(layer: HeatLayer, hour: number): void {
    this.heat.setFrame(layer, hour);
  }
  setHeatmapVisible(visible: boolean): void {
    this.heat.setVisible(visible);
  }

  setTruckTime(utcMs: number | null): void {
    this.truckMs = utcMs;
    const entry = this.selectedId ? this.entries.get(this.selectedId) : undefined;
    const state = utcMs !== null && entry ? truckState(entry.route, entry.geom, utcMs) : null;
    if (!state) {
      this.truck?.remove();
      this.truck = null;
      return;
    }
    if (!this.truck) {
      this.truck = L.marker(state.position as L.LatLngTuple, { icon: pinIcon("truck"), interactive: false, keyboard: false, pane: "markerPane", zIndexOffset: 500 }).addTo(this.map);
      this.truck.getElement()?.setAttribute("aria-hidden", "true");
    } else {
      this.truck.setLatLng(state.position as L.LatLngTuple);
    }
  }

  /* ---------------- lifecycle ---------------- */

  focusContainer(): void {
    this.container.focus();
  }

  destroy(): void {
    this.resizeObserver?.disconnect();
    this.heat.destroy();
    this.map.remove();
  }
}

