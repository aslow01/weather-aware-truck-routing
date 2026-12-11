import { afterEach, describe, expect, it, vi } from "vitest";
import { notifyPermission, requestNotifyPermission, showNotification } from "./notify";

/** The tests run in node: `window`, `document` and `Notification` are simulated. */
type FakeNotification = { title: string; options: NotificationOptions; onclick: (() => void) | null; close: ReturnType<typeof vi.fn> };

function install(permission: NotificationPermission | "unsupported", opts: { hidden?: boolean; throws?: boolean; request?: () => Promise<NotificationPermission> } = {}) {
  const made: FakeNotification[] = [];
  const focus = vi.fn();
  vi.stubGlobal("window", permission === "unsupported" ? { focus } : { focus, Notification: true });
  vi.stubGlobal("document", { hidden: opts.hidden ?? true });
  if (permission !== "unsupported") {
    class Fake {
      static permission = permission;
      static requestPermission = opts.request ?? (() => Promise.resolve(permission));
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(
        public title: string,
        public options: NotificationOptions,
      ) {
        if (opts.throws) throw new TypeError("Illegal constructor");
        made.push(this);
      }
    }
    vi.stubGlobal("Notification", Fake);
  }
  return { made, focus };
}

afterEach(() => vi.unstubAllGlobals());

describe("notifyPermission", () => {
  it("is unsupported where the browser has no Notification", () => {
    install("unsupported");
    expect(notifyPermission()).toBe("unsupported");
  });

  it("reports default, granted and denied as the browser says", () => {
    for (const p of ["default", "granted", "denied"] as const) {
      install(p);
      expect(notifyPermission()).toBe(p);
    }
  });
});

describe("requestNotifyPermission", () => {
  it("does not ask where it is unsupported", async () => {
    install("unsupported");
    expect(await requestNotifyPermission()).toBe("unsupported");
  });

  it("returns what the user chose", async () => {
    install("default", { request: () => Promise.resolve("granted") });
    expect(await requestNotifyPermission()).toBe("granted");
    install("default", { request: () => Promise.resolve("denied") });
    expect(await requestNotifyPermission()).toBe("denied");
  });

  it("falls back to the current permission when the request throws", async () => {
    install("default", { request: () => Promise.reject(new Error("blocked")) });
    expect(await requestNotifyPermission()).toBe("default");
  });
});

describe("showNotification", () => {
  it("shows one notification when granted and the tab is hidden, and its click brings the tab back", () => {
    const { made, focus } = install("granted", { hidden: true });
    const onClick = vi.fn();
    showNotification("Title", "Body", onClick);
    expect(made).toHaveLength(1);
    expect(made[0]?.title).toBe("Title");
    expect(made[0]?.options).toMatchObject({ body: "Body", tag: "wtr-forecast" });
    made[0]?.onclick?.();
    expect(focus).toHaveBeenCalled();
    expect(onClick).toHaveBeenCalled();
    expect(made[0]?.close).toHaveBeenCalled();
  });

  it("stays silent when the tab is visible (the in-app alert is enough)", () => {
    const { made } = install("granted", { hidden: false });
    showNotification("T", "B", () => undefined);
    expect(made).toHaveLength(0);
  });

  it("stays silent when denied, not asked yet, or unsupported", () => {
    for (const p of ["denied", "default", "unsupported"] as const) {
      const { made } = install(p);
      showNotification("T", "B", () => undefined);
      expect(made).toHaveLength(0);
    }
  });

  it("does not fail when the constructor throws (some browsers only allow a service worker)", () => {
    install("granted", { throws: true });
    expect(() => showNotification("T", "B", () => undefined)).not.toThrow();
  });
});
