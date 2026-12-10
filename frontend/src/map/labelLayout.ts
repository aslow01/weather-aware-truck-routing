/** Route labels on the map: pick, for each label in priority order, the first spot that is free. */

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface LabelRequest {
  id: string;
  /** Label size in pixels. */
  w: number;
  h: number;
  /** Centres to try, in order of preference (container pixels). */
  candidates: ReadonlyArray<{ x: number; y: number }>;
}

const EDGE = 4;
const GAP = 4;

function overlaps(a: Rect, b: Rect, gap: number): boolean {
  return a.x0 < b.x1 + gap && a.x1 + gap > b.x0 && a.y0 < b.y1 + gap && a.y1 + gap > b.y0;
}

/**
 * For every request (highest priority first) returns the index of the candidate to use, or `null` to hide it.
 * A spot must be inside the map, clear of the controls in `blocked` and clear of the labels already placed.
 * The first request is never hidden: when no spot is clear it keeps its first candidate.
 */
export function layoutLabels(
  requests: readonly LabelRequest[],
  bounds: { w: number; h: number },
  blocked: readonly Rect[],
): Map<string, number | null> {
  const placed: Rect[] = [...blocked];
  const result = new Map<string, number | null>();
  requests.forEach((r, order) => {
    let chosen: number | null = null;
    for (let i = 0; i < r.candidates.length && chosen === null; i++) {
      const c = r.candidates[i] as { x: number; y: number };
      const rect = { x0: c.x - r.w / 2, y0: c.y - r.h / 2, x1: c.x + r.w / 2, y1: c.y + r.h / 2 };
      const inside = rect.x0 >= EDGE && rect.y0 >= EDGE && rect.x1 <= bounds.w - EDGE && rect.y1 <= bounds.h - EDGE;
      if (inside && !placed.some((p) => overlaps(rect, p, GAP))) {
        chosen = i;
        placed.push(rect);
      }
    }
    if (chosen === null && order === 0 && r.candidates.length > 0) {
      chosen = 0;
      const c = r.candidates[0] as { x: number; y: number };
      placed.push({ x0: c.x - r.w / 2, y0: c.y - r.h / 2, x1: c.x + r.w / 2, y1: c.y + r.h / 2 });
    }
    result.set(r.id, chosen);
  });
  return result;
}
