import type { RouteOption } from "../api/types";
import { formatMiles } from "../lib/format";
import { LEVEL_INFO } from "../lib/risk";

/** One segment per checkpoint in mile order; width is proportional to the miles it represents. Decorative. */
export function RiskStrip({ route }: { route: RouteOption }) {
  const total = route.checkpoints.reduce((s, c) => s + c.represented_mi, 0) || 1;
  return (
    <div className="risk-strip-wrap" aria-hidden="true">
      <div className="risk-strip">
        {route.checkpoints.map((c) => (
          <span
            key={c.index}
            className="risk-strip__seg"
            style={{ flexGrow: c.represented_mi / total, backgroundColor: LEVEL_INFO[c.level].fill }}
          />
        ))}
      </div>
      <div className="risk-strip__scale">
        <span>0</span>
        <span>{formatMiles(route.distance_mi)}</span>
      </div>
    </div>
  );
}
