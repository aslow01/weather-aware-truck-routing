import { useEffect, useRef, useState, type Ref } from "react";
import { LEVELS, LEVEL_INFO, dotRadius } from "../lib/risk";
import { ChevronDownIcon } from "./icons";

export function MapLegend({ legendRef }: { legendRef: Ref<HTMLDivElement> }) {
  const [shown, setShown] = useState(true);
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
              Legend
            </h2>
            <button id="legend-toggle" type="button" className="btn-text" onClick={() => { toggled.current = true; setShown(false); }}>
              Hide legend
            </button>
          </div>
          <p className="legend__text">Checkpoints: weather when the truck arrives</p>
          <ul className="legend__levels">
            {LEVELS.map((l) => (
              <li key={l}>
                <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                  <circle cx="10" cy="10" r={dotRadius(l, true)} fill={LEVEL_INFO[l].fill} stroke="#111827" strokeWidth="1.25" />
                </svg>
                <span>{LEVEL_INFO[l].label}</span>
              </li>
            ))}
          </ul>
          <p className="legend__text legend__text--routes">Routes</p>
          <ul className="legend__routes">
            <li>
              <svg width="32" height="10" viewBox="0 0 32 10" aria-hidden="true">
                <line x1="1" y1="5" x2="31" y2="5" stroke="#1D4ED8" strokeWidth="4" strokeLinecap="round" />
              </svg>
              <span>Recommended</span>
            </li>
            <li>
              <svg width="32" height="10" viewBox="0 0 32 10" aria-hidden="true">
                <line x1="1" y1="5" x2="31" y2="5" stroke="#475569" strokeWidth="3" strokeDasharray="8 6" />
              </svg>
              <span>Other routes</span>
            </li>
          </ul>
          <p className="legend__text">Heatmap: weather everywhere at the selected hour.</p>
        </section>
      ) : (
        <button id="legend-toggle" type="button" className="legend__show" onClick={() => { toggled.current = true; setShown(true); }}>
          <ChevronDownIcon size={14} />
          <span>Show legend</span>
        </button>
      )}
    </div>
  );
}
