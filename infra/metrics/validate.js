// Pure validation and sanitizing for the usage-metrics Worker. No Cloudflare APIs here, so it runs
// under node:test. Rule of the module: only values that match a closed vocabulary are kept.
// Free text, places, coordinates, IP addresses and full user agents are never accepted or stored.

export const ALLOWED_ORIGINS = [
  "https://rutas.matiasormeno.com.ar",
  "https://weather-aware-truck-routing-bju6.onrender.com",
  "http://localhost:5173",
  "http://127.0.0.1:8000",
];

export const MAX_BODY_BYTES = 2048;

const LANGS = ["en", "es", "fr", "pt"];
const FORMATS = ["csv", "json", "print", "link"];
const DEVICES = ["mobile", "desktop"];

// Prop types: each rule returns the cleaned value, or undefined to drop the prop.
const lower = (max) => (v) => (typeof v === "string" && new RegExp(`^[a-z_]{1,${max}}$`).test(v) ? v : undefined);
const slug = (v) => (typeof v === "string" && /^[a-z0-9_-]{1,24}$/.test(v) ? v : undefined);
const oneOf = (list) => (v) => (typeof v === "string" && list.includes(v) ? v : undefined);
const bool = (v) => (typeof v === "boolean" ? v : undefined);
const int = (min, max) => (v) => (Number.isInteger(v) && v >= min && v <= max ? v : undefined);

const RULES = {
  format: oneOf(FORMATS),
  lang: oneOf(LANGS),
  view: lower(24),
  ok: bool,
  on: bool,
  error: lower(40),
  ms: int(0, 600000),
  count: int(0, 50),
  routes: int(0, 20),
  example: slug,
  metric: lower(24),
};

const NONE = [];
// Event allowlist, with the props each one may carry.
export const EVENTS = {
  page_view: NONE,
  plan_submitted: ["example"],
  plan_ok: ["ms", "routes"],
  plan_error: ["error", "ms"],
  example_clicked: ["example"],
  why_opened: ["view"],
  cost_opened: NONE,
  export_used: ["format"],
  share_link: NONE,
  watch_toggled: ["on"],
  history_opened: NONE,
  compare_opened: NONE,
  fleet_opened: NONE,
  sample_fleet_loaded: NONE,
  driver_opened: NONE,
  stops_requested: ["count"],
  lang_changed: ["lang"],
  leave_now: NONE,
  metric_toggle: ["metric", "view"],
  print: NONE,
};

const SESSION = /^[A-Za-z0-9_-]{16,32}$/;
const REF = /^[a-z0-9_-]{1,24}$/;
const HOST = /^[a-z0-9]([a-z0-9.-]{0,62}[a-z0-9])?$/;
const VIEW = /^[a-z_]{1,24}$/;
const BOT_UA =
  /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|pingdom|uptime|monitor|preview|fetch|curl|wget|python|java\/|go-http|okhttp|axios|puppeteer|playwright|phantom|selenium|httpclient|scrapy|facebookexternalhit|whatsapp|telegram|discord|slack/i;

const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Reads only the allowlisted props of an event. Unknown keys and invalid values are dropped. */
export function sanitizeProps(event, props) {
  const allowed = EVENTS[event];
  if (!allowed || !isPlain(props)) return {};
  const clean = {};
  for (const key of allowed) {
    if (!Object.hasOwn(props, key)) continue;
    const value = RULES[key](props[key]);
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}

/**
 * Turns the request body text into a row to store, or { ok: false }.
 * Row: { event, session, props (JSON text or null), ref, referrer, device, lang, view }.
 */
export function parseBody(text) {
  if (typeof text !== "string" || text.length === 0) return { ok: false, reason: "empty" };
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return { ok: false, reason: "too_large" };
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, reason: "bad_json" };
  }
  if (!isPlain(body)) return { ok: false, reason: "bad_shape" };
  const { e, s, p, r, rf, d, l, v } = body;
  if (typeof e !== "string" || !Object.hasOwn(EVENTS, e)) return { ok: false, reason: "bad_event" };
  if (typeof s !== "string" || !SESSION.test(s)) return { ok: false, reason: "bad_session" };
  const props = sanitizeProps(e, p);
  return {
    ok: true,
    row: {
      event: e,
      session: s,
      props: Object.keys(props).length ? JSON.stringify(props) : null,
      ref: typeof r === "string" && REF.test(r) ? r : null,
      referrer: typeof rf === "string" && HOST.test(rf) ? rf : null,
      device: typeof d === "string" && DEVICES.includes(d) ? d : null,
      lang: typeof l === "string" && LANGS.includes(l) ? l : null,
      view: typeof v === "string" && VIEW.test(v) ? v : null,
    },
  };
}

/** Allowed CORS origin echoed back, or null. Exact match only. */
export function allowedOrigin(origin) {
  return typeof origin === "string" && ALLOWED_ORIGINS.includes(origin) ? origin : null;
}

export function isBot(userAgent) {
  return !userAgent || BOT_UA.test(userAgent);
}

/** Global Privacy Control or Do Not Track: the visit is not recorded. */
export function isOptOut(get) {
  return get("Sec-GPC") === "1" || get("DNT") === "1";
}

/** Two-letter country code from Cloudflare, or null (Cloudflare uses "XX" and "T1" for unknown/Tor). */
export function cleanCountry(country) {
  return typeof country === "string" && /^[A-Z0-9]{2}$/.test(country) && country !== "XX" && country !== "T1" ? country : null;
}
