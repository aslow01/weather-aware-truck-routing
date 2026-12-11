import { useEffect, useRef, useState, type Ref } from "react";
import { t } from "../i18n";
import { formatMilesWhole } from "../lib/format";
import { ChevronDownIcon, XIcon } from "./icons";

export function MapLegend({ legendRef, cellMi = null }: { legendRef: Ref<HTMLDivElement>; cellMi?: number | null }) {
  // Folded by default: the dock already carries the scale and the route key, so the map stays clear.
  const [shown, setShown] = useState(false);
  const toggled = useRef(false);
  // The button that was pressed disappears: keep keyboard focus on its replacement.
  useEffect(() => {
    if (toggled.current) document.getElementById("legend-toggle")?.focus();
  }, [shown]);
  return (
    <div className="legend" ref={legendRef} data-collapsed={shown ? undefined : "true"}>
      {shown ? (
        <section className="legend__panel" aria-labelledby="legend-heading">
          <div className="legend__top">
            <h2 id="legend-heading" className="legend__heading">
              {t("legend.title")}
            </h2>
            <button id="legend-toggle" type="button" className="legend__hide" onClick={() => { toggled.current = true; setShown(false); }}>
              <XIcon size={14} />
              <span className="sr-only">{t("legend.hide")}</span>
            </button>
          </div>
          <p className="legend__text">{t("legend.dots")}</p>
          <p className="legend__text">{cellMi ? t("legend.heatmapCells", { size: formatMilesWhole(cellMi) }) : t("legend.heatmap")}</p>
        </section>
      ) : (
        <button id="legend-toggle" type="button" className="legend__show" onClick={() => { toggled.current = true; setShown(true); }}>
          <ChevronDownIcon size={14} />
          <span>{t("legend.title")}</span>
        </button>
      )}
    </div>
  );
}
