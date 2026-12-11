import { t } from "../i18n";
import { track } from "../lib/track";
import { useUnits } from "../state/useUnits";
import { changeUnits } from "../state/units";
import type { UnitSystem } from "../lib/units";

interface Props {
  /** Polite live region of the app: says which system is on. */
  onAnnounce(message: string): void;
}

/** Imperial (default) or metric for everything that is a reading or a distance; the buttons say what they switch. */
export function UnitsSwitch({ onAnnounce }: Props) {
  const units = useUnits();
  const choose = (next: UnitSystem) => {
    if (next === units) return;
    changeUnits(next);
    track("metric_toggle", { metric: next, view: "units" });
    onAnnounce(t(next === "metric" ? "units.metricName" : "units.imperialName"));
  };
  return (
    <div className="units-seg" role="group" aria-label={t("units.group")} title={t("units.note")}>
      <button type="button" className="units-seg__item" aria-pressed={units === "imperial"} aria-label={t("units.imperialName")} onClick={() => choose("imperial")}>
        <span aria-hidden="true">{t("units.imperial")}</span>
      </button>
      <button type="button" className="units-seg__item" aria-pressed={units === "metric"} aria-label={t("units.metricName")} onClick={() => choose("metric")}>
        <span aria-hidden="true">{t("units.metric")}</span>
      </button>
    </div>
  );
}
