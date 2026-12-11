import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { track } from "./track";

/** The tests run in node: `window`, `navigator`, `document` and `sessionStorage` are simulated. */
function install(opts: { search?: string; referrer?: string; dnt?: string; gpc?: boolean; beacon?: boolean | "missing"; lang?: string; width?: number } = {}) {
  const store = new Map<string, string>();
  const sent: { url: string; body: string }[] = [];
  const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
  const navigatorMock: Record<string, unknown> = { language: "es-AR", doNotTrack: opts.dnt ?? null, globalPrivacyControl: opts.gpc };
  if (opts.beacon !== "missing") {
    navigatorMock.sendBeacon = vi.fn((url: string, blob: Blob) => {
      sent.push({ url, body: (blob as unknown as { __text: string }).__text });
      return opts.beacon !== false;
    });
  }
  // Blob text is read synchronously in node via a tiny stand-in.
  vi.stubGlobal("Blob", class { constructor(parts: string[], public options: { type: string }) { (this as unknown as { __text: string }).__text = parts.join(""); } });
  vi.stubGlobal("window", { location: { search: opts.search ?? "", pathname: "/", hostname: "rutas.matiasormeno.com.ar" }, innerWidth: opts.width ?? 1280 });
  vi.stubGlobal("navigator", navigatorMock);
  vi.stubGlobal("document", { referrer: opts.referrer ?? "", documentElement: { lang: opts.lang ?? "" } });
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
  vi.stubGlobal("fetch", fetchMock);
  return { sent, fetchMock, store };
}

describe("track", () => {
  beforeEach(() => vi.stubEnv("VITE_METRICS_URL", "https://metricas.example/e"));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("does nothing when VITE_METRICS_URL is unset", () => {
    vi.stubEnv("VITE_METRICS_URL", "");
    const { sent, fetchMock } = install();
    track("page_view");
    expect(sent).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends one beacon with a session id, device and language", () => {
    const { sent } = install({ lang: "en" });
    track("page_view");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://metricas.example/e");
    const body = JSON.parse(sent[0]!.body);
    expect(body.e).toBe("page_view");
    expect(body.s).toMatch(/^[A-Za-z0-9_-]{16,32}$/);
    expect(body).toMatchObject({ d: "desktop", l: "en", v: "home", p: {} });
    expect(body.r).toBeUndefined();
  });

  it("keeps the same session id within a tab and uses mobile under 768 px", () => {
    const { sent } = install({ width: 390 });
    track("page_view");
    track("print");
    const [a, b] = sent.map((s) => JSON.parse(s.body));
    expect(a.s).toBe(b.s);
    expect(a.d).toBe("mobile");
  });

  it("captures ?ref= once and keeps it for later events", () => {
    const { sent, store } = install({ search: "?ref=Spotter&x=1" });
    track("page_view");
    vi.stubGlobal("window", { location: { search: "", pathname: "/", hostname: "rutas.matiasormeno.com.ar" }, innerWidth: 1280 });
    track("print");
    expect(JSON.parse(sent[0]!.body).r).toBe("spotter");
    expect(JSON.parse(sent[1]!.body).r).toBe("spotter");
    expect(store.get("wtr.ref")).toBe("spotter");
  });

  it("ignores a ref that is not a short slug", () => {
    const { sent } = install({ search: "?ref=<script>alert(1)</script>" });
    track("page_view");
    expect(JSON.parse(sent[0]!.body).r).toBeUndefined();
  });

  it("sends the referrer host only, never the path, and skips our own host", () => {
    const a = install({ referrer: "https://www.linkedin.com/in/someone?x=1" });
    track("page_view");
    expect(JSON.parse(a.sent[0]!.body).rf).toBe("www.linkedin.com");
    vi.unstubAllGlobals();
    const b = install({ referrer: "https://rutas.matiasormeno.com.ar/other" });
    track("page_view");
    expect(JSON.parse(b.sent[0]!.body).rf).toBeUndefined();
  });

  it("keeps only primitive props and shortens strings", () => {
    const { sent } = install();
    track("plan_error", { error: "x".repeat(100), ms: 12.6, ok: false, bad: { a: 1 } } as never);
    const p = JSON.parse(sent[0]!.body).p;
    expect(p.error).toHaveLength(40);
    expect(p.ms).toBe(13);
    expect(p.ok).toBe(false);
    expect(p.bad).toBeUndefined();
  });

  it("respects Do Not Track and Global Privacy Control", () => {
    const a = install({ dnt: "1" });
    track("page_view");
    expect(a.sent).toHaveLength(0);
    vi.unstubAllGlobals();
    const b = install({ gpc: true });
    track("page_view");
    expect(b.sent).toHaveLength(0);
    expect(b.fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to fetch keepalive when sendBeacon is missing or refuses", () => {
    const a = install({ beacon: "missing" });
    track("page_view");
    expect(a.fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = a.fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init).toMatchObject({ method: "POST", keepalive: true, credentials: "omit" });
    vi.unstubAllGlobals();
    const b = install({ beacon: false });
    track("page_view");
    expect(b.fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never throws, even when everything is broken", () => {
    install();
    vi.stubGlobal("sessionStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } });
    expect(() => track("page_view")).not.toThrow();
    vi.stubGlobal("navigator", { sendBeacon: () => { throw new Error("boom"); } });
    expect(() => track("page_view")).not.toThrow();
    vi.stubGlobal("window", undefined);
    expect(() => track("page_view")).not.toThrow();
  });
});
