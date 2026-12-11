import { Suspense, lazy, useEffect, useId, type ReactNode } from "react";
import type { ConfigResponse } from "../api/types";
import { t } from "../i18n";
import { formatInteger } from "../lib/format";
import { formatWeightText } from "../lib/weightInput";
import { parseLocal } from "../lib/zoneMath";
import type { FieldErrors, FieldKey, TripValues } from "../lib/validation";
import { AlertCircleIcon, ArrowRightIcon, SpinnerIcon } from "./icons";
import type { PlaceInputProps } from "./PlaceCombobox";

/* The suggestions are a separate chunk (the list of places is a separate file again): the plain field is what shows until it is there. */
const loadCombobox = () => import("./PlaceCombobox");
const PlaceCombobox = lazy(loadCombobox);

function PlaceInput(p: PlaceInputProps) {
  const plain = (
    <input
      id={p.id}
      className="input"
      type="text"
      name={p.name}
      autoComplete="off"
      maxLength={200}
      placeholder={p.placeholder}
      value={p.value}
      readOnly={p.readOnly}
      aria-invalid={p.invalid || undefined}
      aria-describedby={p.describedBy}
      onChange={(e) => p.onText(e.target.value)}
    />
  );
  return (
    <Suspense fallback={plain}>
      <PlaceCombobox {...p} />
    </Suspense>
  );
}

export type FormMode = "booting" | "idle" | "busy-first" | "busy-replan";

interface Props {
  config: ConfigResponse | null;
  mode: FormMode;
  values: TripValues;
  errors: FieldErrors;
  zones: ReadonlyArray<{ value: string; label: string }>;
  heading: string | null;
  onChange(patch: Partial<TripValues>): void;
  onSubmit(): void;
  /** Set the departure to now (rounded up to 5 minutes) and find routes. */
  onLeaveNow(): void;
}

export const FIELD_ID: Record<FieldKey, string> = {
  origin: "field-origin",
  destination: "field-destination",
  departure: "field-departure",
  tz: "field-tz",
  weight_lb: "field-weight",
  interval_mi: "field-interval",
};

function Field({
  field,
  label,
  hint,
  error,
  children,
}: {
  field: FieldKey;
  label: string;
  hint?: string;
  error?: string | undefined;
  children: (aria: { id: string; describedBy: string; invalid: boolean }) => ReactNode;
}) {
  const id = FIELD_ID[field];
  const ids = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ");
  return (
    <div className={error ? "field field--invalid" : "field"}>
      <label htmlFor={id} className="field__label">
        {label}
      </label>
      {children({ id, describedBy: ids, invalid: Boolean(error) })}
      {hint ? (
        <p id={`${id}-hint`} className="field__hint">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="field__error">
          <AlertCircleIcon size={16} />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}

export function TripForm({ config, mode, values, errors, zones, heading, onChange, onSubmit, onLeaveNow }: Props) {
  const intervalHintId = useId();
  const busy = mode === "busy-first" || mode === "busy-replan";
  const disabledSubmit = mode === "booting" || busy;
  const submitLabel =
    mode === "booting" ? t("form.connecting") : mode === "busy-first" ? t("form.finding") : mode === "busy-replan" ? t("form.updating") : t("form.submit");
  useEffect(() => {
    void loadCombobox();
  }, []);
  const intervals = config?.intervals_mi ?? [10, 25, 50];
  const intervalError = errors.interval_mi;

  return (
    <form
      className="trip-form"
      noValidate
      aria-busy={busy}
      onSubmit={(e) => {
        e.preventDefault();
        if (!disabledSubmit) onSubmit();
      }}
    >
      {heading ? <h2 className="section-title">{heading}</h2> : null}

      <div className="itinerary">
        <Field field="origin" label={t("form.origin")} error={errors.origin}>
          {({ id, describedBy, invalid }) => (
            <PlaceInput
              id={id}
              name="origin"
              value={values.origin}
              placeholder={t("form.placePlaceholder")}
              readOnly={busy}
              invalid={invalid}
              describedBy={describedBy || undefined}
              onText={(origin) => onChange({ origin, originPick: undefined })}
              onPick={(pick) => onChange({ origin: pick.label, originPick: pick })}
            />
          )}
        </Field>

        <Field field="destination" label={t("form.destination")} error={errors.destination}>
          {({ id, describedBy, invalid }) => (
            <PlaceInput
              id={id}
              name="destination"
              value={values.destination}
              placeholder={t("form.placePlaceholder")}
              readOnly={busy}
              invalid={invalid}
              describedBy={describedBy || undefined}
              onText={(destination) => onChange({ destination, destinationPick: undefined })}
              onPick={(pick) => onChange({ destination: pick.label, destinationPick: pick })}
            />
          )}
        </Field>

      </div>

      <Field field="departure" label={t("form.departure")} hint={t("form.departureHint")} error={errors.departure}>
        {({ id, describedBy, invalid }) => (
          <div className="input-action">
            <input
              id={id}
              className="input"
              type="datetime-local"
              name="departure"
              // A date that does not exist (a link with 2026-02-30) would make the browser warn: the field stays empty and the error says why.
              value={parseLocal(values.departure) ? values.departure : ""}
              readOnly={busy}
              aria-invalid={invalid || undefined}
              aria-describedby={describedBy || undefined}
              onChange={(e) => onChange({ departure: e.target.value })}
            />
            <button type="button" className="btn btn--secondary input-action__btn" title={t("form.leaveNowName")} aria-disabled={disabledSubmit || undefined} onClick={() => !disabledSubmit && onLeaveNow()}>
              {t("form.leaveNow")}
            </button>
          </div>
        )}
      </Field>

      <Field field="tz" label={t("form.timeZone")} hint={t("form.timeZoneHint")} error={errors.tz}>
        {({ id, describedBy, invalid }) => (
          <div className="select-wrap">
            <select
              id={id}
              className="input input--select"
              name="tz"
              value={values.tz}
              disabled={busy}
              aria-invalid={invalid || undefined}
              aria-describedby={describedBy || undefined}
              onChange={(e) => onChange({ tz: e.target.value })}
            >
              <option value="">{t("zone.auto")}</option>
              {zones.map((z) => (
                <option key={z.value} value={z.value}>
                  {z.label}
                </option>
              ))}
            </select>
          </div>
        )}
      </Field>

      <Field field="weight_lb" label={t("form.weight")} hint={t("form.weightHint", { max: formatInteger(150000) })} error={errors.weight_lb}>
        {({ id, describedBy, invalid }) => (
          <div className="input-suffix">
            <input
              id={id}
              className="input input--suffix"
              type="text"
              name="weight_lb"
              inputMode="numeric"
              autoComplete="off"
              value={values.weight}
              readOnly={busy}
              aria-invalid={invalid || undefined}
              aria-describedby={describedBy || undefined}
              onChange={(e) => onChange({ weight: e.target.value })}
              onBlur={(e) => onChange({ weight: formatWeightText(e.target.value) })}
            />
            <span className="input-suffix__unit" aria-hidden="true">
              lb
            </span>
          </div>
        )}
      </Field>

      <fieldset
        id={FIELD_ID.interval_mi}
        className={intervalError ? "fieldset fieldset--invalid" : "fieldset"}
        aria-describedby={[intervalHintId, intervalError ? `${FIELD_ID.interval_mi}-error` : null].filter(Boolean).join(" ")}
        tabIndex={-1}
      >
        <legend className="field__label">{t("form.interval")}</legend>
        <div className="segmented" role="presentation">
          {intervals.map((mi) => (
            <label key={mi} className="segmented__item">
              <input
                type="radio"
                name="interval_mi"
                value={String(mi)}
                checked={values.interval === String(mi)}
                disabled={busy}
                onChange={() => onChange({ interval: String(mi) })}
              />
              <span>{t("form.intervalOption", { mi })}</span>
            </label>
          ))}
        </div>
        <p id={intervalHintId} className="field__hint">
          {t("form.intervalHint")}
        </p>
        {intervalError ? (
          <p id={`${FIELD_ID.interval_mi}-error`} className="field__error">
            <AlertCircleIcon size={16} />
            <span>{intervalError}</span>
          </p>
        ) : null}
      </fieldset>

      <button type="submit" className={busy ? "btn btn--primary btn--block is-busy" : "btn btn--primary btn--block"} aria-disabled={disabledSubmit || undefined}>
        {busy ? <SpinnerIcon size={16} /> : null}
        <span>{submitLabel}</span>
        {busy || mode === "booting" ? null : <ArrowRightIcon size={16} className="btn__arrow" />}
      </button>
    </form>
  );
}
