import { FORECAST_SLIDER_ID } from "./HeatmapDock";

interface Props {
  hasResults: boolean;
  heatReady: boolean;
  onResults(): void;
}

export function SkipLinks({ hasResults, heatReady, onResults }: Props) {
  return (
    <nav className="skip-links" aria-label="Skip links">
      {hasResults ? (
        <a
          href="#results-headline"
          onClick={(e) => {
            e.preventDefault();
            onResults();
          }}
        >
          Skip to results
        </a>
      ) : null}
      {heatReady ? (
        <a
          href={`#${FORECAST_SLIDER_ID}`}
          onClick={(e) => {
            e.preventDefault();
            document.getElementById(FORECAST_SLIDER_ID)?.focus();
          }}
        >
          Skip to forecast slider
        </a>
      ) : null}
    </nav>
  );
}
