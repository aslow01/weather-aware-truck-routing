import { t, type MessageKey } from "../i18n";
import { type DecidingWord, type LevelExplanation, type Variable, type VariableReading, decidingVariables } from "./explain";
import { NBSP, formatDecimal, formatInteger, formatRate } from "./format";
import { BAND_EDGES, levelLabel } from "./risk";

/** Sentences of "Why this level?" (English source through `t`). The popup and tests read this; the view adds no words. */

export interface WhyText {
  /** One sentence per line, in reading order. */
  lines: string[];
  /** `Wind 11 mph → Low · Rain 0.00 in/hr → Low` or null. */
  others: string | null;
  /** The closing rule line, null for an all-Low checkpoint (its sentence already says it). */
  rule: string | null;
}

const UNIT: Record<Variable, string> = { wind: "mph", rain: "in/hr", snow: "in/hr" };

/** Edge for a sentence: wind in whole mph, rain and snow with one decimal unless a second one is needed (0.25). */
export function formatEdge(variable: Variable, edge: number): string {
  return variable === "wind" ? String(edge) : formatDecimal(edge, 1, 2);
}

export function formatReading(variable: Variable, value: number): string {
  return variable === "wind" ? `${Math.trunc(value)}${NBSP}mph` : `${formatRate(value)}${NBSP}in/hr`;
}

const cap = (v: Variable) => t(`risk.varCap.${v}` as MessageKey);
const low = (v: Variable) => t(`risk.var.${v}` as MessageKey);

/** Short word of a deciding variable: `snow`, `wind + load`. */
export const variableWord = (v: DecidingWord): string => t(`risk.var.${v}` as MessageKey);

/** The Level column's tail: `snow`, `wind + load`, `wind, snow` for a tie; null for a Low checkpoint. */
export function decidingLabel(e: LevelExplanation | null): string | null {
  if (!e || e.kind === "all-low") return null;
  return decidingVariables(e).map(variableWord).join(", ");
}

function bandSentence(e: LevelExplanation, variable: Variable, value: number, band: number): string {
  const edges = BAND_EDGES[variable];
  const shared = { variable: cap(variable), value: formatReading(variable, value), level: levelLabel(e.level) };
  if (band === 4) {
    const from = formatEdge(variable, edges[3] as number);
    // Wind's top band includes its edge (55 mph is No Travel); rain and snow go over it.
    return variable === "wind"
      ? t("risk.why.decidedOpenInclusive", { ...shared, from: `${from}${NBSP}mph` })
      : t("risk.why.decidedOpen", { ...shared, from: `${from}${NBSP}in/hr` });
  }
  const lo = band === 0 ? "0" : formatEdge(variable, edges[band - 1] as number);
  const hi = formatEdge(variable, edges[band] as number);
  return t("risk.why.decided", { ...shared, from: lo, to: `${hi}${NBSP}${UNIT[variable]}` });
}

function others(list: VariableReading[]): string | null {
  if (list.length === 0) return null;
  return list
    .map((o) => t("risk.why.others", { variable: cap(o.variable), value: formatReading(o.variable, o.value), level: levelLabel(o.level) }))
    .join(" · ");
}

export function whyText(e: LevelExplanation, weightLb: number): WhyText {
  if (e.kind === "all-low") return { lines: [t("risk.why.allLow")], others: null, rule: null };
  const level = levelLabel(e.level);
  const lines: string[] = [];
  const first = e.rulers[0];
  if (e.deciding.length === 1 && first && !e.viaLoad) {
    lines.push(bandSentence(e, first.variable, first.value, first.band));
  } else if (e.deciding.length === 1 && first && e.load) {
    lines.push(t("risk.why.loadTable", { mph: Math.trunc(first.value), level: levelLabel(e.load.tableLevel) }));
  } else {
    const [a, b, c] = e.deciding;
    lines.push(
      c && b && a
        ? t("risk.why.tie3", { a: cap(a), b: low(b), c: low(c), level })
        : t("risk.why.tie", { a: cap(a as Variable), b: low(b as Variable), level }),
    );
    const wind = e.rulers.find((r) => r.variable === "wind");
    if (e.viaLoad && wind && e.load) lines.push(t("risk.why.loadTable", { mph: Math.trunc(wind.value), level: levelLabel(e.load.tableLevel) }));
  }
  if (e.viaLoad && e.load) {
    lines.push(t("risk.why.loadRaise", { limit: formatInteger(e.load.limitLb), level: levelLabel(e.load.raisedTo), weight: formatInteger(weightLb) }));
  }
  return { lines, others: others(e.others), rule: t("risk.why.rule") };
}
