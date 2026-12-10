import type { ConfigResponse, ExampleTrip } from "../api/types";
import type { FormMode } from "./TripForm";
import { ArrowRightIcon, SpinnerIcon, TripGlyph } from "./icons";

interface Props {
  config: ConfigResponse | null;
  mode: FormMode;
  /** Label of the example that started the running plan (purely visual). */
  running: string | null;
  onExample(example: ExampleTrip): void;
  /** Hover or focus on a card: the matching arc lights up on the map. */
  onPreview(example: ExampleTrip | null): void;
}

/** Empty state: what the product does, and two trips to try with one click. */
export function Hero({ config, mode, running, onExample, onPreview }: Props) {
  return (
    <section className="hero" aria-label="About this tool">
      <p className="hero__title">Compare truck routes by the weather each one will meet.</p>
      <p className="hero__lead">
        Forecast at every checkpoint for the hour the truck gets there, wind limits by load, and a 48-hour weather corridor.
      </p>

      <div className="examples">
        <p className="examples__label" id="examples-label">
          Try an example:
        </p>
        <div className="examples__chips" role="group" aria-labelledby="examples-label">
          {(config?.examples ?? []).map((ex) => {
            const [from, to] = ex.label.split(" → ");
            const isRunning = running === ex.label && mode !== "idle";
            return (
              <button
                key={ex.label}
                type="button"
                className={isRunning ? "chip chip--example is-running" : "chip chip--example"}
                disabled={mode !== "idle"}
                onClick={() => onExample(ex)}
                onPointerEnter={() => onPreview(ex)}
                onPointerLeave={() => onPreview(null)}
                onFocus={() => onPreview(ex)}
                onBlur={() => onPreview(null)}
              >
                <TripGlyph className="chip__glyph" />
                <span className="chip__label">
                  {to ? (
                    <>
                      <span>{from} →</span> <span>{to}</span>
                    </>
                  ) : (
                    ex.label
                  )}
                </span>
                {isRunning ? <SpinnerIcon size={14} className="chip__arrow" /> : <ArrowRightIcon size={14} className="chip__arrow" />}
                <span className="sr-only">
                  . Plan the example trip {ex.origin} to {ex.destination}
                </span>
              </button>
            );
          })}
        </div>
        {config?.mode === "fixture" ? <p className="field__hint">Demo mode: only these trips are recorded.</p> : null}
      </div>
    </section>
  );
}
