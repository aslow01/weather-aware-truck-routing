import type { RouteOption } from "../api/types";
import { t } from "../i18n";
import { explainCheckpoint } from "../lib/explain";
import { decidingLabel } from "../lib/explainText";
import { formatMileMarker, formatRate } from "../lib/format";
import { LEVEL_INFO, levelLabel } from "../lib/risk";
import { interleaveStops, stopTitle, stopWhen } from "../lib/stops";
import { formatTableEta, parseIso, zoneAbbr } from "../lib/time";
import type { Checkpoint } from "../api/types";
import { BedIcon, CoffeeIcon } from "./icons";
import { StopSuggestions } from "./StopSuggestions";

interface Props {
  route: RouteOption;
  tz: string;
  /** Load weight: the Level column names the variable that decided each checkpoint (`Severe · snow`). */
  weightLb: number;
  /** Checkpoint whose popup is open (row highlighted). */
  openIndex: number | null;
  onMile(index: number, button: HTMLButtonElement): void;
}

/** Level as a dot plus its word: 23 red blocks in a column are noise, the word carries the meaning. */
function LevelDot({ level, why }: { level: keyof typeof LEVEL_INFO; why?: string | null }) {
  return (
    <span className={why ? "lvl lvl--why" : "lvl"}>
      <span className="lvl__dot" data-level={level} aria-hidden="true" />
      {why ? (
        // Two short lines (18 + 16 px = the 34 px row): the level, and under it the variable that decided it.
        <span className="lvl__stack">
          {levelLabel(level)}
          <span className="sr-only">, </span>
          <span className="lvl__why">{why}</span>
        </span>
      ) : (
        levelLabel(level)
      )}
    </span>
  );
}

type Factor = "wind" | "rain" | "snow";

/** The weather value(s) that set the checkpoint's level are shown in bold. */
function deciding(c: Checkpoint, factor: Factor): boolean {
  return c.level !== "low" && c.levels[factor] === c.level;
}

function cell(c: Checkpoint, factor: Factor, value: string, zero: boolean): { className: string; text: string } {
  const classes = ["num"];
  if (zero) classes.push("is-zero");
  if (deciding(c, factor)) classes.push("is-deciding");
  return { className: classes.join(" "), text: value };
}

export function CheckpointTable({ route, tz, weightLb, openIndex, onMile }: Props) {
  const headerAbbr = zoneAbbr(parseIso(route.departure_utc), tz);
  const caption = t("cp.caption", { id: route.id });
  const rows = interleaveStops(route.checkpoints, route.stops);
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={caption}>
      <table className="cp-table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className="cp-table__mile">
              {t("cp.col.mile")}
            </th>
            <th scope="col">{t("cp.col.eta", { zone: headerAbbr })}</th>
            <th scope="col">{t("cp.col.level")}</th>
            <th scope="col" className="num">
              {t("cp.col.wind")}
            </th>
            <th scope="col" className="num">
              {t("cp.col.rain")}
            </th>
            <th scope="col" className="num">
              {t("cp.col.snow")}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            if (row.kind === "stop") {
              return (
                <tr key={`stop-${row.stop.start_utc}`} className="cp-table__stop" data-stop={row.stop.kind}>
                  <td colSpan={6}>
                    {row.stop.kind === "rest_10h" ? <BedIcon size={14} /> : <CoffeeIcon size={14} />}
                    <strong>{stopTitle(row.stop)}</strong> · {stopWhen(row.stop, tz, headerAbbr)} · {t("common.mile", { mile: formatMileMarker(row.stop.mile) })}
                    <StopSuggestions stop={row.stop} />
                  </td>
                </tr>
              );
            }
            const c = row.checkpoint;
            const wind = cell(c, "wind", String(c.weather.wind_mph), false);
            const rain = cell(c, "rain", formatRate(c.weather.rain_in_hr), c.weather.rain_in_hr === 0);
            const snow = cell(c, "snow", formatRate(c.weather.snow_in_hr), c.weather.snow_in_hr === 0);
            return (
              <tr key={c.index} className={openIndex === c.index ? "is-open" : undefined} data-level={c.level} data-index={c.index}>
                <th scope="row" className="cp-table__mile">
                  <button
                    type="button"
                    className="link-btn num"
                    aria-label={t("cp.showOnMap", { mile: formatMileMarker(c.mile) })}
                    onClick={(e) => onMile(c.index, e.currentTarget)}
                  >
                    {formatMileMarker(c.mile)}
                  </button>
                </th>
                <td className="num">{formatTableEta(parseIso(c.eta_utc), tz, headerAbbr)}</td>
                <td>
                  <LevelDot level={c.level} why={decidingLabel(explainCheckpoint(c, weightLb))} />
                </td>
                <td className={wind.className}>{wind.text}</td>
                <td className={rain.className}>{rain.text}</td>
                <td className={snow.className}>{snow.text}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
