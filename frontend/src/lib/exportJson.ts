import type { PlanResponse } from "../api/types";
import { t } from "../i18n";
import { type CostAssumptions, type RouteCost, computeCosts } from "./cost";

/** The JSON file of the export menu: the API's answer untouched, plus the cost estimate and the link. Pure. */
export interface PlanExport {
  format: "weather-truck-routing-plan";
  version: 1;
  share_link: string;
  plan: PlanResponse;
  cost: { note: string; assumptions: CostAssumptions; routes: RouteCost[] };
}

export function buildPlanExport(plan: PlanResponse, cost: CostAssumptions, shareLink: string): PlanExport {
  const ranked = [...plan.routes].sort((a, b) => a.rank - b.rank);
  return {
    format: "weather-truck-routing-plan",
    version: 1,
    share_link: shareLink,
    plan,
    cost: {
      note: t("export.jsonCostNote"),
      assumptions: { ...cost },
      routes: computeCosts(ranked, cost),
    },
  };
}
