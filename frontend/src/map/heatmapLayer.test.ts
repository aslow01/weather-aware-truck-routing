import { describe, expect, it, vi } from "vitest";
import { createFrameScheduler } from "./heatmapLayer";

function fakeRaf() {
  let next = 1;
  const queue = new Map<number, () => void>();
  return {
    raf: (cb: () => void) => {
      const id = next++;
      queue.set(id, cb);
      return id;
    },
    caf: (id: number) => {
      queue.delete(id);
    },
    flush() {
      const cbs = [...queue.values()];
      queue.clear();
      for (const cb of cbs) cb();
    },
    size: () => queue.size,
  };
}

describe("frame scheduler (slider input coalescing)", () => {
  it("requests one animation frame no matter how many inputs arrive; the latest value wins", () => {
    const f = fakeRaf();
    let wanted = -1;
    const drawn: number[] = [];
    const s = createFrameScheduler(() => drawn.push(wanted), f.raf, f.caf);
    for (const hour of [1, 2, 3, 4, 5]) {
      wanted = hour;
      s.request();
    }
    expect(f.size()).toBe(1);
    expect(s.pending).toBe(true);
    f.flush();
    expect(drawn).toEqual([5]);
    expect(s.pending).toBe(false);
  });

  it("schedules again after the frame ran", () => {
    const f = fakeRaf();
    const run = vi.fn();
    const s = createFrameScheduler(run, f.raf, f.caf);
    s.request();
    f.flush();
    s.request();
    f.flush();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("cancel drops the pending frame", () => {
    const f = fakeRaf();
    const run = vi.fn();
    const s = createFrameScheduler(run, f.raf, f.caf);
    s.request();
    s.cancel();
    expect(f.size()).toBe(0);
    f.flush();
    expect(run).not.toHaveBeenCalled();
    expect(s.pending).toBe(false);
    s.cancel(); // idempotent
  });
});
