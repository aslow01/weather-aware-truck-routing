import type { RouteState } from "../api/types";
import { t } from "../i18n";
import { ExternalIcon } from "./icons2";

interface Props {
  attribution: string;
  /** The states the routes cross: their road-information sites, because closures and chain laws are not checked. */
  states?: readonly RouteState[];
}

/** Credit line, and (with a plan on screen) the honest limit of the data plus a link to each state's road information. */
export function AppFooter({ attribution, states = [] }: Props) {
  return (
    <footer className="app-footer">
      {states.length > 0 ? (
        <p className="closures">
          <span>{t("closures.note")}</span>{" "}
          {states.map((s, i) => (
            <span key={s.code}>
              {i > 0 ? " · " : ""}
              <a href={s.road_info_url} target="_blank" rel="noopener noreferrer" aria-label={t("closures.linkName", { state: s.name })}>
                {t("closures.link", { state: s.name })}
                <ExternalIcon size={11} className="closures__ext" />
              </a>
            </span>
          ))}
        </p>
      ) : null}
      <p>{attribution}</p>
      {import.meta.env.VITE_METRICS_URL ? <p>{t("footer.metrics")}</p> : null}
    </footer>
  );
}
