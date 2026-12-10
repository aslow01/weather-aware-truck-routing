import L from "leaflet";
import type { Checkpoint, PlanResponse, RouteId, RouteOption } from "../api/types";
import type { HeatLayer } from "../lib/heatColor";
import { formatMileMarker, formatRouteLabelParts } from "../lib/format";
import { type DecodedRoute, positionAtMile, prepareGeometry, vertexAtFraction } from "../lib/polyline";
import { stopTitle, stopWhen } from "../lib/stops";
import { zoneAbbr } from "../lib/time";
import { DOT_STROKE, DOT_STROKE_WIDTH, LEVEL_INFO, dotRadius, levelLabel } from "../lib/risk";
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
}

export interface Insets {
  /** `[x, y]` pixels kept free at the top-left (legend) and bottom-right (dock) when fitting and panning. */
  topLeft: [number, number];
  bottomRight: [number, number];
}

export interface MapOptions {
  tileUrl: string;
  attributionHtml: string;
  reducedMotion: boolean;
  getInsets(): Insets;
  onRouteClick(id: RouteId): void;
  onCheckpointOpened(routeId: RouteId, index: number): void;
  onPopupClosed(): void;
}

const US_CENTER: L.LatLngTuple = [39.5, -98.35];
const US_ZOOM = 4;
const CHECKPOINT_PANE = "checkpoints";
/** Other spots along a route to try for its label, after its own preferred one. */
const LABEL_FRACTIONS = [0.5, 0.3, 0.7, 0.2, 0.8, 0.4, 0.6, 0.1, 0.9] as const;

interface Entry {
  route: RouteOption;
  geom: DecodedRoute;
  casing: L.Polyline;
  line: L.Polyline;
  hit: L.Polyline;
  label: L.Marker;
  dots: L.CircleMarker[];
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

const SVG_NS = "http://www.w3.org/2000/svg";
function pinIcon(kind: "origin" | "destination" | "truck"): L.DivIcon {
  const wrap = el("div", `pin pin--${kind}`);
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  const d = {
    origin: "M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
    destination: "M8 20V5 M8 5h9l-2 3.5 2 3.5H8",
    truck: "M3 7h11v9H3z M14 10h4l3 3v3h-7z M7 18m-1.6 0a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0 M17 18m-1.6 0a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0",
  }[kind];
  path.setAttribute("d", d);
  svg.append(path);
  wrap.append(svg);
  const size = 28;
  return L.divIcon({ className: "pin-icon", html: wrap, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
}

function stopIcon(kind: "break_30min" | "rest_10h"): L.DivIcon {
  const wrap = el("div", `pin pin--stop pin--${kind}`);
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  // A moon for the overnight rest, a cup for the short break.
  path.setAttribute("d", kind === "rest_10h" ? "M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" : "M5 9h11v5a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4V9z M16 10.5h1.5a2 2 0 0 1 0 4H16");
  svg.append(path);
  wrap.append(svg);
  return L.divIcon({ className: "pin-icon", html: wrap, iconSize: [22, 22], iconAnchor: [11, 11] });
}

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
  private truck: L.Marker | null = null;
  private plan: PlanResponse | null = null;
  private selectedId: RouteId | null = null;
  private previewId: RouteId | null = null;
  private popupReturn: HTMLElement | null = null;
  private swappingPopup = false;
  private truckMs: number | null = null;
  private resizeObserver: ResizeObserver | null = null;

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
    container.setAttribute("role", "region");
    container.setAttribute("aria-label", "Route map");
    container.dataset["markerCount"] = "0";
    container.dataset["routeCount"] = "0";

    L.tileLayer(opts.tileUrl, { maxZoom: 19, attribution: "", crossOrigin: false }).addTo(this.map);
    L.control.attribution({ position: "bottomright", prefix: false }).addAttribution(opts.attributionHtml).addTo(this.map);
    L.control.zoom({ position: "topright", zoomInTitle: "Zoom in", zoomOutTitle: "Zoom out" }).addTo(this.map);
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
        btn.setAttribute("title", "Fit routes");
        btn.setAttribute("aria-label", "Fit routes");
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
      this.map.setView(US_CENTER, US_ZOOM, { animate: false });
      return;
    }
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
  }

  private clearPlan(): void {
    this.map.closePopup();
    for (const e of this.entries.values()) {
      e.casing.remove();
      e.line.remove();
      e.hit.remove();
      e.label.remove();
      for (const d of e.dots) d.remove();
    }
    this.entries.clear();
    for (const m of this.markers) m.remove();
    this.markers = [];
    this.clearStopMarkers();
    this.truck?.remove();
    this.truck = null;
  }

  private clearStopMarkers(): void {
    for (const m of this.stopMarkers) m.remove();
    this.stopMarkers = [];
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
      const text = `${stopTitle(stop)} · ${stopWhen(stop, tz, abbr)} · mile ${formatMileMarker(stop.mile)}`;
      const marker = L.marker(at, { icon: stopIcon(stop.kind), keyboard: false, title: text, alt: "", pane: "markerPane", zIndexOffset: 200 }).addTo(this.map);
      marker.bindTooltip(text, { direction: "top", offset: [0, -10], className: "dot-tooltip" });
      this.stopMarkers.push(marker);
    }
  }

  private addEndpoint(kind: "origin" | "destination", at: L.LatLngTuple): void {
    const m = L.marker(at, { icon: pinIcon(kind), interactive: false, keyboard: false, pane: "markerPane" }).addTo(this.map);
    this.markers.push(m);
  }

  private buildEntry(route: RouteOption, plan: PlanResponse): Entry {
    const geom = prepareGeometry(route.geometry, route.distance_mi);
    const latlngs = geom.points as L.LatLngTuple[];
    const common: L.PolylineOptions = { lineCap: "round", lineJoin: "round", interactive: false, smoothFactor: 1 };
    const casing = L.polyline(latlngs, { ...common, color: "#FFFFFF", weight: 9, className: "route-casing" }).addTo(this.map);
    const line = L.polyline(latlngs, { ...common, className: "route-line" }).addTo(this.map);
    const hit = L.polyline(latlngs, { ...common, interactive: true, color: "#000000", opacity: 0, weight: 16, className: "route-hit" }).addTo(this.map);
    line.getElement()?.setAttribute("data-route-id", route.id);
    hit.on("click", () => this.opts.onRouteClick(route.id));
    hit.on("mouseover", () => this.previewRoute(route.id));
    hit.on("mouseout", () => this.previewRoute(null));

    const worst = levelLabel(route.summary.max_level);
    const parts = formatRouteLabelParts(route.id, route.recommended, route.distance_mi, route.duration_s, worst);
    // One line on a wide map; on a narrow one the CSS breaks it before "worst ..." so it still fits (see .route-label__br).
    const labelEl = el("div", "route-label");
    labelEl.append(el("span", "", parts.main), el("span", "route-label__sep", " · "), el("br", "route-label__br"), el("span", "", parts.worst));
    labelEl.dataset["route"] = route.id;
    const label = L.marker(vertexAtFraction(geom, labelFraction(route.id)) as L.LatLngTuple, {
      icon: L.divIcon({ className: "route-label-icon", html: labelEl, iconSize: [0, 0] }),
      interactive: false,
      keyboard: false,
      pane: "tooltipPane",
    }).addTo(this.map);
    label.getElement()?.setAttribute("aria-hidden", "true");

    const dots = route.checkpoints.map((cp) => this.buildDot(route, cp, plan));
    return { route, geom, casing, line, hit, label, dots };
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
      e.line.setStyle({ color: base.color, weight, opacity: base.opacity * dim, dashArray: base.dashArray ?? undefined });
      e.casing.setStyle({
        color: base.casing?.color ?? "#FFFFFF",
        weight: base.casing ? base.casing.weight + (isPreview ? 2 : 0) : weight,
        opacity: base.casing ? dim : 0,
      });
      e.casing.bringToFront();
      e.line.bringToFront();
      const lab = e.label.getElement()?.firstElementChild;
      lab?.classList.toggle("route-label--selected", id === this.selectedId);
    }
    for (const id of order) this.entries.get(id)?.hit.bringToFront();
    this.restyleDots(order);
    this.syncStopMarkers();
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
    const chosen = layoutLabels(requests, { w: size.x, h: size.y }, this.controlRects());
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
      const sorted = e.route.checkpoints.map((cp, i) => ({ cp, dot: e.dots[i] as L.CircleMarker })).sort((a, b) => a.cp.score - b.cp.score);
      for (const { cp, dot } of sorted) {
        dot.setStyle({ opacity: selected ? 1 : 0.75, fillOpacity: selected ? 1 : 0.75 });
        dot.setRadius(dotRadius(cp.level, selected));
        dot.bringToFront();
      }
    }
  }

  /* ---------------- view ---------------- */

  fitRoutes(): void {
    const all: L.LatLngTuple[] = [];
    for (const e of this.entries.values()) all.push(...(e.geom.points as L.LatLngTuple[]));
    if (all.length === 0) {
      this.map.setView(US_CENTER, US_ZOOM, { animate: !this.opts.reducedMotion });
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
      close.setAttribute("aria-label", "Close");
      close.setAttribute("title", "Close");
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

