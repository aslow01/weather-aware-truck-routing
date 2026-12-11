import { Suspense, lazy, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import type { PlanResponse, RouteId } from "../api/types";

/* The sheet itself (a long component) is a separate chunk, fetched as soon as there is a plan to print. */
const loadSheet = () => import("./PrintSheetBody");
const PrintSheetBody = lazy(loadSheet);

interface Props {
  plan: PlanResponse;
  /** The route whose stops and checkpoint table are printed (the one on the map); the recommended route if none. */
  routeId: RouteId | null;
  demo: boolean;
}

/** True while the browser prints: Ctrl+P and the Export menu both fire `beforeprint`; the sheet exists only for that moment. */
export function usePrinting(): boolean {
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    // flushSync: the browser lays the page out right after the event, so the sheet must already be in the DOM.
    const before = () => flushSync(() => setPrinting(true));
    const after = () => setPrinting(false);
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, []);
  return printing;
}

/**
 * The plan as a dispatch sheet for `window.print()` and "Save as PDF". It is rendered only while printing, so the
 * screen (and screen readers, and tests) never see a second copy of the page; on paper everything else is hidden
 * (styles-print.css). The map does not print: the risk strips carry the picture.
 */
export function PrintSheet(props: Props) {
  const printing = usePrinting();
  useEffect(() => {
    void loadSheet();
  }, []);
  return printing ? (
    <Suspense fallback={null}>
      <PrintSheetBody {...props} />
    </Suspense>
  ) : null;
}

