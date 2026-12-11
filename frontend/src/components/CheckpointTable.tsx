import { Fragment } from "react";
import type { RouteOption } from "../api/types";
import { t } from "../i18n";
import { explainCheckpoint } from "../lib/explain";
import { decidingLabel } from "../lib/explainText";
import { type Chip, type ChipKind, chipBadge, chipsAtMile, kindOfCode, routeChips } from "../lib/advisories";
import { formatMileMarker, formatRateNumber, formatRateWithUnit, formatSpeed, formatSpeedNumber } from "../lib/format";
import { speedUnit, rateUnit } from "../lib/units";
import { zoneAtMile } from "../lib/planZone";
import { passLine } from "../lib/roads";
import { leadTagText, leadTagTip, weatherLines } from "../lib/weatherText";
import { isValidZone } from "../lib/zoneMath";
import { LEVEL_INFO, levelLabel } from "../lib/risk";
import { interleaveStops, stopTitle, stopWhen } from "../lib/stops";
import { formatTableEta, parseIso, zoneAbbr } from "../lib/time";
import type { Checkpoint } from "../api/types";
import { BedIcon, CoffeeIcon } from "./icons";
import { MoonIcon, MountainIcon } from "./icons2";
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

/** The badges of a checkpoint: the app's own advisories that cover it, then the NWS alerts that reach its mile. */
function badgesOf(c: Checkpoint, chips: readonly Chip[]): ChipKind[] {
  const kinds: ChipKind[] = [];
  for (const code of c.advisories ?? []) kinds.push(kindOfCode(code));
  if (chipsAtMile(chips, c.mile).some((x) => x.kind === "nws")) kinds.unshift("nws");
  return [...new Set(kinds)];
}

export function CheckpointTable({ route, tz, weightLb, openIndex, onMile }: Props) {
  const headerAbbr = zoneAbbr(parseIso(route.departure_utc), tz);
  const caption = t("cp.caption", { id: route.id });
  const rows = interleaveStops(route.checkpoints, route.stops);
  const chips = routeChips(route, tz);
  const zoneOf = (c: Checkpoint): string => (c.tz && isValidZone(c.tz) ? c.tz : tz);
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
            <th scope="col">{t("cp.col.conditions")}</th>
            <th scope="col" className="num cp-col-num">
              {t("cp.col.wind", { unit: speedUnit() })}
            </th>
            <th scope="col" className="num cp-col-num">
              {t("cp.col.rain", { unit: rateUnit() })}
            </th>
            <th scope="col" className="num cp-col-num">
              {t("cp.col.snow", { unit: rateUnit() })}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            if (row.kind === "stop") {
              return (
                <tr key={`stop-${row.stop.start_utc}`} className="cp-table__stop" data-stop={row.stop.kind}>
                  <td colSpan={7}>
                    {row.stop.kind === "rest_10h" ? <BedIcon size={14} /> : <CoffeeIcon size={14} />}
                    <strong>{stopTitle(row.stop)}</strong> · {stopWhen(row.stop, zoneAtMile(route, row.stop.mile, tz), headerAbbr)} · {t("common.mile", { mile: formatMileMarker(row.stop.mile) })}
                    <StopSuggestions stop={row.stop} />
                  </td>
                </tr>
              );
            }
            const c = row.checkpoint;
            const wind = cell(c, "wind", formatSpeedNumber(c.weather.wind_mph), false);
            const rain = cell(c, "rain", formatRateNumber(c.weather.rain_in_hr), c.weather.rain_in_hr === 0);
            const snow = cell(c, "snow", formatRateNumber(c.weather.snow_in_hr), c.weather.snow_in_hr === 0);
            const lines = weatherLines(c.weather);
            const lead = leadTagText(c.lead);
            const badges = badgesOf(c, chips);
            const night = c.weather.is_day === false;
            const classes = [openIndex === c.index ? "is-open" : "", night ? "is-night" : ""].filter(Boolean).join(" ");
            return (
              <Fragment key={c.index}>
                {c.high_point ? (
                  <tr className="cp-table__pass" data-pass="">
                    <td colSpan={7}>
                      <MountainIcon size={14} />
                      <span className="sr-only">{t("cp.passRow")}: </span>
                      <strong>{passLine(c.high_point, c.weather.freezing_level_ft, c.weather.temp_f)}</strong>
                    </td>
                  </tr>
                ) : null}
              <tr className={classes || undefined} data-level={c.level} data-index={c.index} data-night={night || undefined}>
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
                <td className="num cp-table__eta">
                  {formatTableEta(parseIso(c.eta_utc), zoneOf(c), headerAbbr)}
                  {night ? (
                    <span className="cp-table__night" title={t("cp.nightTip")}>
                      <MoonIcon size={12} />
                      <span className="sr-only">{t("cp.night")}</span>
                    </span>
                  ) : null}
                  {lead ? (
                    <span className="lead-tag" title={leadTagTip(c.lead) ?? undefined}>
                      {lead}
                    </span>
                  ) : null}
                </td>
                <td>
                  <LevelDot level={c.level} why={decidingLabel(explainCheckpoint(c, weightLb))} />
                </td>
                <td className="cp-table__cond">
                  {lines.temperature ? <span className="cond__temp num">{lines.temperature}</span> : null}
                  {lines.sky || badges.length > 0 ? (
                    <span className="cond__sky">
                      {lines.sky}
                      {badges.map((k) => (
                        <span key={k} className={`adv-badge adv-badge--${k}`}>
                          {chipBadge(k)}
                        </span>
                      ))}
                    </span>
                  ) : null}
                </td>
                <td className={`${wind.className} cp-col-num`}>{wind.text}</td>
                <td className={`${rain.className} cp-col-num`}>{rain.text}</td>
                <td className={`${snow.className} cp-col-num`}>{snow.text}</td>
              </tr>
              {/* On a narrow table the three numeric columns are hidden and their values go on a line of their own
                  under the row (container query in styles-realism.css): the values that set the level are never off
                  to the right behind a sideways scroll. */}
              <tr className={`cp-table__nums ${classes}`.trim()} data-nums="">
                <td colSpan={7}>
                  <span className={wind.className}>{t("cp.nums.wind", { value: formatSpeed(c.weather.wind_mph) })}</span>
                  {" · "}
                  <span className={rain.className}>{t("cp.nums.rain", { value: formatRateWithUnit(c.weather.rain_in_hr) })}</span>
                  {" · "}
                  <span className={snow.className}>{t("cp.nums.snow", { value: formatRateWithUnit(c.weather.snow_in_hr) })}</span>
                </td>
              </tr>
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
