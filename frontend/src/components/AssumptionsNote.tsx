import { t } from "../i18n";

export function AssumptionsNote() {
  return (
    <section className="assumptions" aria-label={t("assumptions.label")}>
      <p>{t("assumptions.eta")}</p>
      <p>{t("assumptions.miles")}</p>
    </section>
  );
}
