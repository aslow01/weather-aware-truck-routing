import { useEffect, useRef, useState } from "react";
import type { RouteId } from "../api/types";
import { t, type MessageKey } from "../i18n";
import { COST_FIELDS, COST_LIMITS, type CostField, type RouteCost, formatUsd, parseCostInput } from "../lib/cost";
import { costStore } from "../lib/costStore";
import { formatDecimal } from "../lib/format";
import { useLocale } from "../i18n/useLocale";
import { AlertCircleIcon, XIcon } from "./icons";
import { useCostAssumptions } from "./useCost";

interface Props {
  id: string;
  /** Costs in rank order (best first). */
  costs: RouteCost[];
  recommendedId: RouteId | null;
  /** A re-plan is running: the previous totals stay, dimmed. */
  busy: boolean;
  onClose(): void;
}

const DEBOUNCE_MS = 300;
const UNIT: Record<CostField, MessageKey> = { diesel: "cost.unit.diesel", mpg: "cost.unit.mpg", pay: "cost.unit.hour", delay: "cost.unit.hour" };
const LABEL: Record<CostField, MessageKey> = { diesel: "cost.diesel", mpg: "cost.mpg", pay: "cost.pay", delay: "cost.delay" };
const ERROR: Record<CostField, MessageKey> = { diesel: "cost.err.diesel", mpg: "cost.err.mpg", pay: "cost.err.pay", delay: "cost.err.delay" };

type Drafts = Record<CostField, string>;

/** Drafts show what the store holds, with the active language's decimal mark (the parser takes a dot or a comma). */
const draftOf = (n: number): string => formatDecimal(n, 0, 2);
const draftsFrom = (a: Record<CostField, number>): Drafts => ({ diesel: draftOf(a.diesel), mpg: draftOf(a.mpg), pay: draftOf(a.pay), delay: draftOf(a.delay) });

export function CostPanel({ id, costs, recommendedId, busy, onClose }: Props) {
  const assumptions = useCostAssumptions();
  const [drafts, setDrafts] = useState<Drafts>(() => draftsFrom(assumptions));
  const [message, setMessage] = useState("");
  const timers = useRef<Partial<Record<CostField, number>>>({});
  const locale = useLocale();
  const shown = useRef(locale);
  useEffect(() => {
    // The language changed: the numbers are written again with its decimal mark (not while the user is typing).
    if (shown.current === locale) return;
    shown.current = locale;
    setDrafts(draftsFrom(costStore.get()));
  }, [locale]);

  useEffect(
    () => () => {
      for (const timer of Object.values(timers.current)) window.clearTimeout(timer);
    },
    [],
  );

  const onInput = (field: CostField, raw: string) => {
    setDrafts((d) => ({ ...d, [field]: raw }));
    window.clearTimeout(timers.current[field]);
    const n = parseCostInput(field, raw);
    // An invalid value keeps the last valid totals on screen and shows the field error.
    if (n !== null) timers.current[field] = window.setTimeout(() => costStore.set({ [field]: n }), DEBOUNCE_MS);
  };

  const reset = () => {
    for (const timer of Object.values(timers.current)) window.clearTimeout(timer);
    costStore.reset();
    setDrafts(draftsFrom(costStore.get()));
    setMessage(t("cost.resetDone"));
  };

  return (
    <section id={id} className="cost-panel" aria-labelledby={`${id}-title`}>
      <div className="cost-panel__head">
        <h3 id={`${id}-title`} className="cost-panel__title">
          {t("cost.title")}
        </h3>
        <button type="button" className="btn-text" onClick={reset}>
          {t("cost.reset")}
        </button>
        <button type="button" className="icon-btn" aria-label={t("cost.close")} onClick={onClose}>
          <XIcon size={16} />
        </button>
      </div>
      <p className="cost-panel__note">{t("cost.note")}</p>

      <div className="cost-panel__grid">
        {COST_FIELDS.map((field) => {
          const inputId = `${id}-${field}`;
          const invalid = parseCostInput(field, drafts[field]) === null;
          const lim = COST_LIMITS[field];
          const hint = field === "delay";
          const describedBy = [hint ? `${inputId}-hint` : null, invalid ? `${inputId}-error` : null].filter(Boolean).join(" ");
          return (
            <div key={field} className={invalid ? "field field--invalid" : "field"}>
              <label htmlFor={inputId} className="field__label">
                {t(LABEL[field])}
              </label>
              <div className="input-suffix">
                <input
                  id={inputId}
                  className="input input--suffix cost-input"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  maxLength={6}
                  value={drafts[field]}
                  data-min={lim.min}
                  data-max={lim.max}
                  aria-invalid={invalid || undefined}
                  aria-describedby={describedBy || undefined}
                  onChange={(e) => onInput(field, e.target.value)}
                />
                <span className="input-suffix__unit cost-unit">{t(UNIT[field])}</span>
              </div>
              {hint ? (
                <p id={`${inputId}-hint`} className="field__hint">
                  {t("cost.delayHint")}
                </p>
              ) : null}
              {invalid ? (
                <p id={`${inputId}-error`} className="field__error">
                  <AlertCircleIcon size={16} />
                  <span>{t(ERROR[field])}</span>
                </p>
              ) : null}
            </div>
          );
        })}
      </div>

      <table className="cost-table num" aria-busy={busy || undefined} data-busy={busy || undefined}>
        <caption className="sr-only">{t("cost.caption")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("cost.col.route")}</th>
            <th scope="col">{t("cost.col.fuel")}</th>
            <th scope="col">{t("cost.col.driver")}</th>
            <th scope="col">{t("cost.col.delay")}</th>
            <th scope="col">{t("cost.col.total")}</th>
          </tr>
        </thead>
        <tbody>
          {costs.map((c) => (
            <tr key={c.id}>
              <th scope="row">
                <span className={c.id === recommendedId ? "cost-table__tile cost-table__tile--rec" : "cost-table__tile"} aria-hidden="true">
                  {c.id}
                </span>
                <span className="sr-only">{t("cost.route", { id: c.id })}</span>
              </th>
              <td>{formatUsd(c.fuel)}</td>
              <td>{formatUsd(c.driver)}</td>
              <td>{formatUsd(c.delay)}</td>
              <td className="cost-table__total">
                {formatUsd(c.total)}
                {c.cheapest ? <span className="pill">{t("cost.cheapest")}</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="cost-panel__formula">{t("cost.formula")}</p>
      <p className="sr-only" role="status">
        {message}
      </p>
    </section>
  );
}
