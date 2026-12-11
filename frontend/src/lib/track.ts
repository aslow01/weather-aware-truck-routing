/**
 * Privacy-friendly first-party usage metrics (see docs/DECISIONS.md and infra/metrics/).
 *
 * `track(event, props?)` sends one small allowlisted event to our own Worker. It never sends
 * free text, places, coordinates or user agents; the server keeps no IP either. It does nothing
 * when VITE_METRICS_URL is unset (dev, tests, fixture mode) or when the browser sends
 * Do Not Track / Global Privacy Control. It never throws.
 *
 * Call sites to add later (event, props):
 *   page_view            once at startup (main.tsx / App mount)
 *   plan_submitted       when the plan form is submitted           { example?: example id }
 *   plan_ok              when a plan finishes                      { ms, routes }
 *   plan_error           when a plan fails                         { error: code, ms? }
 *   example_clicked      example route chip                        { example: id }
 *   why_opened           "why this route" panel                    { view? }
 *   cost_opened          cost panel
 *   export_used          CSV / JSON / print / link export          { format: csv|json|print|link }
 *   share_link           share link copied
 *   watch_toggled        watch / notifications switch              { on }
 *   history_opened       history list
 *   compare_opened       compare view
 *   fleet_opened         fleet view
 *   sample_fleet_loaded  sample fleet button
 *   driver_opened        driver view
 *   stops_requested      stops added to the plan                   { count }
 *   lang_changed         language switch                           { lang: en|es|fr|pt }
 *   leave_now            "leave now" action
 *   metric_toggle        metric switch on a chart                  { metric, view? }
 *   print                print action
 * Do not put any user text into props: only the closed values listed above are accepted.
 */

export type TrackEvent =
  | "page_view" | "plan_submitted" | "plan_ok" | "plan_error" | "example_clicked" | "why_opened"
  | "cost_opened" | "export_used" | "share_link" | "watch_toggled" | "history_opened" | "compare_opened"
  | "fleet_opened" | "sample_fleet_loaded" | "driver_opened" | "stops_requested" | "lang_changed"
  | "leave_now" | "metric_toggle" | "print";

export type TrackProps = Partial<Record<
  "format" | "lang" | "view" | "error" | "example" | "metric" | "ok" | "on" | "ms" | "count" | "routes",
  string | number | boolean
>>;

const SID_KEY = "wtr.sid";
const REF_KEY = "wtr.ref";
const RF_KEY = "wtr.rf";
const LANGS = ["en", "es", "fr", "pt"];

function randomId(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); // 22 base64url chars
}

function optedOut(): boolean {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  const win = window as Window & { doNotTrack?: string };
  return nav.globalPrivacyControl === true || nav.doNotTrack === "1" || win.doNotTrack === "1";
}

/** Reads a per-tab value, computing and storing it once (an empty string means "none"). */
function once(key: string, compute: () => string): string {
  const saved = sessionStorage.getItem(key);
  if (saved !== null) return saved;
  const value = compute();
  sessionStorage.setItem(key, value);
  return value;
}

function refFromUrl(): string {
  const ref = new URLSearchParams(window.location.search).get("ref")?.toLowerCase() ?? "";
  return /^[a-z0-9_-]{1,24}$/.test(ref) ? ref : "";
}

function referrerHost(): string {
  try {
    if (!document.referrer) return "";
    const host = new URL(document.referrer).hostname.toLowerCase();
    return host === window.location.hostname || host.length > 64 ? "" : host;
  } catch {
    return "";
  }
}

function currentLang(): string {
  const raw = (document.documentElement?.lang || navigator.language || "").slice(0, 2).toLowerCase();
  return LANGS.includes(raw) ? raw : "";
}

function currentView(): string {
  const first = window.location.pathname.split("/").filter(Boolean)[0]?.toLowerCase().replace(/[^a-z_]/g, "_") ?? "";
  return (first || "home").slice(0, 24);
}

/** Only primitives, short strings, a few keys: the server validates again and drops the rest. */
function cleanProps(props: TrackProps | undefined): Record<string, string | number | boolean> {
  const clean: Record<string, string | number | boolean> = {};
  if (!props) return clean;
  for (const key of Object.keys(props).slice(0, 8)) {
    const value = props[key as keyof TrackProps];
    if (typeof value === "string") clean[key] = value.slice(0, 40);
    else if (typeof value === "number" && Number.isFinite(value)) clean[key] = Math.round(value);
    else if (typeof value === "boolean") clean[key] = value;
  }
  return clean;
}

export function track(event: TrackEvent, props?: TrackProps): void {
  try {
    const url = import.meta.env.VITE_METRICS_URL as string | undefined;
    if (!url || typeof window === "undefined" || typeof navigator === "undefined") return;
    if (optedOut()) return;
    const payload = JSON.stringify({
      e: event,
      s: once(SID_KEY, randomId),
      p: cleanProps(props),
      r: once(REF_KEY, refFromUrl) || undefined,
      rf: once(RF_KEY, referrerHost) || undefined,
      d: window.innerWidth < 768 ? "mobile" : "desktop",
      l: currentLang() || undefined,
      v: currentView(),
    });
    if (typeof navigator.sendBeacon === "function") {
      // A text/plain body keeps the request "simple": no CORS preflight.
      if (navigator.sendBeacon(url, new Blob([payload], { type: "text/plain" }))) return;
    }
    void fetch(url, {
      method: "POST",
      body: payload,
      headers: { "Content-Type": "text/plain" },
      keepalive: true,
      credentials: "omit",
      mode: "cors",
    }).catch(() => undefined);
  } catch {
    // Metrics must never break the app.
  }
}
