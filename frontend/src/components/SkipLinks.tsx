import { t } from "../i18n";
import { FORECAST_SLIDER_ID } from "./HeatmapDock";

interface Props {
  hasResults: boolean;
  heatReady: boolean;
  onResults(): void;
}

export function SkipLinks({ hasResults, heatReady, onResults }: Props) {
  return (
    <nav className="skip-links" aria-label={t("skip.label")}>
      {hasResults ? (
        <a
          href="#results-headline"
          onClick={(e) => {
            e.preventDefault();
            onResults();
          }}
        >
          {t("skip.results")}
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
          {t("skip.slider")}
        </a>
      ) : null}
    </nav>
  );
}
