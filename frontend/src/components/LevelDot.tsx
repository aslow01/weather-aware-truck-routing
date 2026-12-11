import type { RiskLevel } from "../api/types";
import { levelLabel } from "../lib/risk";

/** A level mark that always comes with its word (color is never the only signal). */
export function LevelDot({ level, label = true }: { level: RiskLevel; label?: boolean }) {
  return (
    <span className="lvl">
      <span className="lvl__dot" data-level={level} aria-hidden="true" />
      {label ? <span className="lvl__word">{levelLabel(level)}</span> : null}
    </span>
  );
}

export function LevelBadge({ level }: { level: RiskLevel }) {
  return <span className={`badge badge--${level}`}>{levelLabel(level)}</span>;
}
