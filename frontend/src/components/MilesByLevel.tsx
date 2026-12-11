import type { MilesByLevel as Miles } from "../api/types";
import { t } from "../i18n";
import { formatMilesNumber } from "../lib/format";
import { distanceUnit } from "../lib/units";
import { LEVELS, levelLabel } from "../lib/risk";

export function MilesByLevel({ miles }: { miles: Miles }) {
  return (
    <table className="miles">
      <caption className="sr-only">{t("miles.caption")}</caption>
      <thead>
        <tr>
          {LEVELS.map((l) => (
            <th key={l} scope="col">
              <span className="swatch" data-level={l} aria-hidden="true" />
              {levelLabel(l)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        <tr>
          {LEVELS.map((l) => {
            const v = miles[l];
            const cls = v === 0 ? "is-zero" : l === "severe" || l === "no_travel" ? "is-strong" : "";
            return (
              <td key={l} className={`num ${cls}`}>
                {formatMilesNumber(v)}
                {l === "no_travel" ? <span className="miles__unit">{"\u00A0"}{distanceUnit()}</span> : null}
              </td>
            );
          })}
        </tr>
      </tbody>
    </table>
  );
}
