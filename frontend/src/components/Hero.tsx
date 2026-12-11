import type { ConfigResponse, ExampleTrip } from "../api/types";
import { t } from "../i18n";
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
    <section className="hero" aria-label={t("hero.label")}>
      <p className="hero__title">{t("hero.title")}</p>
      <p className="hero__lead">{t("hero.lead")}</p>

      <div className="examples">
        <p className="examples__label" id="examples-label">
          {t("hero.tryExample")}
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
                <span className="sr-only">{t("hero.planExample", { origin: ex.origin, destination: ex.destination })}</span>
              </button>
            );
          })}
        </div>
        {config?.mode === "fixture" ? <p className="field__hint">{t("hero.demoOnly")}</p> : null}
      </div>
    </section>
  );
}
