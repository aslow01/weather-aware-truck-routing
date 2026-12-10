import { useId, type ReactNode } from "react";
import type { ConfigResponse, ExampleTrip } from "../api/types";
import { formatWeightText } from "../lib/weightInput";
import type { FieldErrors, FieldKey, TripValues } from "../lib/validation";
import { AlertCircleIcon, SpinnerIcon } from "./icons";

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
  onExample(example: ExampleTrip): void;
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

export function TripForm({ config, mode, values, errors, zones, heading, onChange, onSubmit, onExample }: Props) {
  const intervalHintId = useId();
  const busy = mode === "busy-first" || mode === "busy-replan";
  const disabledSubmit = mode === "booting" || busy;
  const submitLabel =
    mode === "booting" ? "Connecting…" : mode === "busy-first" ? "Finding routes…" : mode === "busy-replan" ? "Updating routes…" : "Find routes";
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

      <div className="examples">
        <p className="examples__label" id="examples-label">
          Try an example:
        </p>
        <div className="examples__chips" role="group" aria-labelledby="examples-label">
          {(config?.examples ?? []).map((ex) => (
            <button
              key={ex.label}
              type="button"
              className="chip"
              disabled={mode !== "idle"}
              onClick={() => onExample(ex)}
            >
              {ex.label}
              <span className="sr-only">
                . Plan the example trip {ex.origin} to {ex.destination}
              </span>
            </button>
          ))}
        </div>
        {config?.mode === "fixture" ? (
          <p className="field__hint">Demo mode: only these trips are recorded.</p>
        ) : null}
      </div>

      <Field field="origin" label="Origin" error={errors.origin}>
        {({ id, describedBy, invalid }) => (
          <input
            id={id}
            className="input"
            type="text"
            name="origin"
            autoComplete="off"
            maxLength={200}
            placeholder="City, ST or lat, lon"
            value={values.origin}
            readOnly={busy}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy || undefined}
            onChange={(e) => onChange({ origin: e.target.value })}
          />
        )}
      </Field>

      <Field field="destination" label="Destination" error={errors.destination}>
        {({ id, describedBy, invalid }) => (
          <input
            id={id}
            className="input"
            type="text"
            name="destination"
            autoComplete="off"
            maxLength={200}
            placeholder="City, ST or lat, lon"
            value={values.destination}
            readOnly={busy}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy || undefined}
            onChange={(e) => onChange({ destination: e.target.value })}
          />
        )}
      </Field>

      <Field field="departure" label="Departure" hint="Up to 5 days ahead (forecast limit)." error={errors.departure}>
        {({ id, describedBy, invalid }) => (
          <input
            id={id}
            className="input"
            type="datetime-local"
            name="departure"
            value={values.departure}
            readOnly={busy}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy || undefined}
            onChange={(e) => onChange({ departure: e.target.value })}
          />
        )}
      </Field>

      <Field field="tz" label="Time zone (for departure and all times shown)" error={errors.tz}>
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
              {zones.map((z) => (
                <option key={z.value} value={z.value}>
                  {z.label}
                </option>
              ))}
            </select>
          </div>
        )}
      </Field>

      <Field field="weight_lb" label="Load weight" hint="Cargo weight, 0–150,000." error={errors.weight_lb}>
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
        <legend className="field__label">Checkpoint every</legend>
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
              <span>{mi} mi</span>
            </label>
          ))}
        </div>
        <p id={intervalHintId} className="field__hint">
          Shorter spacing is more precise and takes a little longer.
        </p>
        {intervalError ? (
          <p id={`${FIELD_ID.interval_mi}-error`} className="field__error">
            <AlertCircleIcon size={16} />
            <span>{intervalError}</span>
          </p>
        ) : null}
      </fieldset>

      <button type="submit" className="btn btn--primary btn--block" aria-disabled={disabledSubmit || undefined}>
        {busy ? <SpinnerIcon size={16} /> : null}
        <span>{submitLabel}</span>
      </button>
    </form>
  );
}
