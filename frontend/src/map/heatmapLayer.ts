/**
 * Canvas layer that shows the heatmap raster on a Leaflet map.
 *
 * One viewport-sized `<canvas>` in its own pane (`heatmap`, z-index 350, `pointer-events: none`). Per frame
 * (`setFrame`) the raster is rendered into a reused buffer, `putImageData` on an offscreen canvas, then ONE
 * `drawImage` scales it onto the lattice bounds with smoothing on. Moving the map only repeats the draw step
 * (`moveend`, `zoomend`, `resize`, `viewreset`); the canvas is hidden on `zoomstart`. Slider input is coalesced:
 * the latest `(layer, hour)` wins and at most one `requestAnimationFrame` is pending. No network. The draw blurs by about
 * half a lattice cell (`ctx.filter`, where the browser has it) so the level steps read as weather, not as tiles.
 *
 * `MapView` owns the Leaflet map and one instance of this layer; it forwards `setHeatmap`, `setHeatmapFrame` and
 * `setHeatmapVisible` here.
 */
import type { Map as LeafletMap } from "leaflet";
import type { HeatLayer } from "../lib/heatColor";
import { PIXELS_PER_CELL, type PreparedHeatmap, createFrameBuffer, renderFrame } from "./heatRaster";

export const HEATMAP_PANE = "heatmap";
export const HEATMAP_PANE_Z_INDEX = "350";

/** Performance measure name (`performance.getEntriesByName("heat:draw")`). */
export const DRAW_MEASURE = "heat:draw";

/** Coalesces requests so at most one animation frame is pending; the callback reads the latest wanted state. */
export interface FrameScheduler {
  request(): void;
  cancel(): void;
  readonly pending: boolean;
}

export function createFrameScheduler(
  run: () => void,
  raf: (cb: () => void) => number = (cb) => requestAnimationFrame(cb),
  caf: (id: number) => void = (id) => cancelAnimationFrame(id),
): FrameScheduler {
  let id: number | null = null;
  return {
    request() {
      if (id !== null) return;
      id = raf(() => {
        id = null;
        run();
      });
    },
    cancel() {
      if (id !== null) caf(id);
      id = null;
    },
    get pending() {
      return id !== null;
    },
  };
}

export interface HeatmapLayerHandle {
  /** Install a prepared heatmap (or `null` to clear). Does not draw until a frame is set. */
  setPrepared(prepared: PreparedHeatmap | null): void;
  /** Wanted frame; drawn in the next animation frame (latest value wins). */
  setFrame(layer: HeatLayer, hour: number): void;
  /** `Show heatmap` off hides the canvas only; the frame stays in memory. */
  setVisible(visible: boolean): void;
  /** Repeat the draw step for the current view (after the container changed size, for instance). */
  redraw(): void;
  destroy(): void;
}

export function createHeatmapLayer(map: LeafletMap): HeatmapLayerHandle {
  const pane = map.getPane(HEATMAP_PANE) ?? map.createPane(HEATMAP_PANE);
  pane.style.zIndex = HEATMAP_PANE_Z_INDEX;
  pane.style.pointerEvents = "none";

  const canvas = document.createElement("canvas");
  canvas.className = "heatmap-canvas";
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.position = "absolute";
  canvas.style.left = "0";
  canvas.style.top = "0";
  canvas.style.pointerEvents = "none";
  canvas.style.visibility = "hidden";
  pane.appendChild(canvas);
  const ctx = canvas.getContext("2d");

  let prepared: PreparedHeatmap | null = null;
  let offscreen: HTMLCanvasElement | null = null;
  let offCtx: CanvasRenderingContext2D | null = null;
  let buffer: Uint8ClampedArray<ArrayBuffer> | null = null;
  let image: ImageData | null = null;
  let wanted: { layer: HeatLayer; hour: number } | null = null;
  let rendered = false;
  let visible = true;
  let destroyed = false;

  function hide(): void {
    canvas.style.visibility = "hidden";
  }

  /** Step 3: one `drawImage` of the raster at the container pixels of the lattice bounds. */
  function draw(): void {
    if (destroyed || !ctx) return;
    if (!prepared || !offscreen || !visible || !rendered) {
      hide();
      return;
    }
    const size = map.getSize();
    if (canvas.width !== size.x) canvas.width = size.x;
    if (canvas.height !== size.y) canvas.height = size.y;
    // The canvas lives in a pane that moves while dragging; put it back on the container's top-left corner.
    const origin = map.containerPointToLayerPoint([0, 0]);
    canvas.style.transform = `translate3d(${Math.round(origin.x)}px, ${Math.round(origin.y)}px, 0)`;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const { south, west, north, east } = prepared.bounds;
    const nw = map.latLngToContainerPoint([north, west]);
    const se = map.latLngToContainerPoint([south, east]);
    const w = se.x - nw.x;
    const h = se.y - nw.y;
    const offscreenView = nw.x >= size.x || nw.y >= size.y || se.x <= 0 || se.y <= 0;
    if (w > 0 && h > 0 && !offscreenView) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      // Levels are quantized per cell: a blur of half a cell (on screen) melts the steps. Without `ctx.filter` it is the plain draw.
      const cellPx = (w * PIXELS_PER_CELL) / prepared.width;
      const canBlur = "filter" in ctx;
      if (canBlur) ctx.filter = `blur(${Math.max(2, cellPx * 0.5).toFixed(1)}px)`;
      ctx.drawImage(offscreen, nw.x, nw.y, w, h);
      if (canBlur) ctx.filter = "none";
    }
    canvas.style.visibility = "visible";
  }

  /** Step 2 + 3 for the wanted frame, inside one animation frame. */
  function drawWanted(): void {
    if (destroyed || !prepared || !wanted || !buffer || !image || !offCtx) return;
    const t0 = performance.now();
    renderFrame(prepared, wanted.layer, wanted.hour, buffer);
    offCtx.putImageData(image, 0, 0);
    rendered = true;
    draw();
    if (typeof performance.measure === "function") {
      performance.measure(DRAW_MEASURE, { start: t0, end: performance.now() });
    }
  }

  const scheduler = createFrameScheduler(drawWanted);

  const onMove = (): void => draw();
  const onZoomStart = (): void => hide();
  map.on("moveend zoomend resize viewreset", onMove);
  map.on("zoomstart", onZoomStart);

  return {
    setPrepared(next) {
      scheduler.cancel();
      prepared = next;
      rendered = false;
      offscreen = null;
      offCtx = null;
      buffer = null;
      image = null;
      if (next && next.width > 0 && next.height > 0) {
        offscreen = document.createElement("canvas");
        offscreen.width = next.width;
        offscreen.height = next.height;
        offCtx = offscreen.getContext("2d");
        const frame = createFrameBuffer(next);
        buffer = frame;
        image = new ImageData(frame, next.width, next.height);
        if (wanted) scheduler.request();
      }
      draw();
    },
    setFrame(layer, hour) {
      wanted = { layer, hour };
      if (prepared) scheduler.request();
    },
    setVisible(next) {
      visible = next;
      draw();
    },
    redraw: draw,
    destroy() {
      destroyed = true;
      scheduler.cancel();
      map.off("moveend zoomend resize viewreset", onMove);
      map.off("zoomstart", onZoomStart);
      canvas.remove();
    },
  };
}
