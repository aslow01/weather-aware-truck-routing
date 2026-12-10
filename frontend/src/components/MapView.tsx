import { memo, useEffect, useRef, type MutableRefObject } from "react";
import type { RouteId } from "../api/types";
import { MapController, type Insets } from "../map/mapController";

export interface MapHandlers {
  getInsets(): Insets;
  onRouteClick(id: RouteId): void;
  onCheckpointOpened(routeId: RouteId, index: number): void;
  onPopupClosed(): void;
}

interface Props {
  mapRef: MutableRefObject<MapController | null>;
  tileUrl: string;
  /** Labels-only tiles drawn above the heatmap; empty string for none. */
  labelsUrl: string;
  attributionHtml: string;
  reducedMotion: boolean;
  handlers: MapHandlers;
}

/**
 * The Leaflet map is created once. Every later change goes through the imperative handle in `mapRef`,
 * so React state changes never re-render the map.
 */
export const MapView = memo(function MapView({ mapRef, tileUrl, labelsUrl, attributionHtml, reducedMotion, handlers }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const controller = new MapController(node, {
      tileUrl,
      labelsUrl,
      attributionHtml,
      reducedMotion,
      getInsets: () => latest.current.getInsets(),
      onRouteClick: (id) => latest.current.onRouteClick(id),
      onCheckpointOpened: (r, i) => latest.current.onCheckpointOpened(r, i),
      onPopupClosed: () => latest.current.onPopupClosed(),
    });
    mapRef.current = controller;
    return () => {
      controller.destroy();
      mapRef.current = null;
    };
    // The map is created once; options never change after mount, so the effect has no dependencies.
  }, []);

  return <div ref={host} className="map" />;
});
