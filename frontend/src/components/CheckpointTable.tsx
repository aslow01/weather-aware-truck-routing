import type { RouteOption } from "../api/types";
import { formatMileMarker, formatRate } from "../lib/format";
import { LEVEL_INFO } from "../lib/risk";
import { interleaveStops, stopTitle, stopWhen } from "../lib/stops";
import { formatTableEta, parseIso, zoneAbbr } from "../lib/time";
import type { Checkpoint } from "../api/types";
import { BedIcon, CoffeeIcon } from "./icons";

interface Props {
  route: RouteOption;
  tz: string;
  /** Checkpoint whose popup is open (row highlighted). */
  openIndex: number | null;
  onMile(index: number, button: HTMLButtonElement): void;
}

/** Level as a dot plus its word: 23 red blocks in a column are noise, the word carries the meaning. */
function LevelDot({ level }: { level: keyof typeof LEVEL_INFO }) {
  return (
    <span className="lvl">
      <span className="lvl__dot" data-level={level} aria-hidden="true" />
      {LEVEL_INFO[level].label}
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

export function CheckpointTable({ route, tz, openIndex, onMile }: Props) {
  const headerAbbr = zoneAbbr(parseIso(route.departure_utc), tz);
  const caption = `Route ${route.id} checkpoints`;
  const rows = interleaveStops(route.checkpoints, route.stops);
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={caption}>
      <table className="cp-table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className="cp-table__mile">
              Mile
            </th>
            <th scope="col">ETA ({headerAbbr})</th>
            <th scope="col">Level</th>
            <th scope="col" className="num">
              Wind mph
            </th>
            <th scope="col" className="num">
              Rain in/hr
            </th>
            <th scope="col" className="num">
              Snow in/hr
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
                    <strong>{stopTitle(row.stop)}</strong> · {stopWhen(row.stop, tz, headerAbbr)} · mile {formatMileMarker(row.stop.mile)}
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
                    aria-label={`Show the checkpoint at mile ${formatMileMarker(c.mile)} on the map`}
                    onClick={(e) => onMile(c.index, e.currentTarget)}
                  >
                    {formatMileMarker(c.mile)}
                  </button>
                </th>
                <td className="num">{formatTableEta(parseIso(c.eta_utc), tz, headerAbbr)}</td>
                <td>
                  <LevelDot level={c.level} />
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
