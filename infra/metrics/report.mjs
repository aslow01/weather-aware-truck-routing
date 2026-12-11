#!/usr/bin/env node
// Owner-side usage report. Reads the D1 database through wrangler (no dependencies, needs
// `npx wrangler login` once). Usage:
//   node report.mjs [--db spotter-metrics] [--days 30] [--local] [report.html]
// Prints tables to stdout; with a path argument it also writes a self-contained HTML file.

import { exec } from "node:child_process";
import { writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { summarizeUptime } from "./uptime.js";

const run = promisify(exec);

// Events that count as "used a feature" in the funnel (not the page load, the plan itself or the language).
const FEATURES = [
  "why_opened", "cost_opened", "export_used", "share_link", "watch_toggled", "history_opened", "compare_opened",
  "fleet_opened", "sample_fleet_loaded", "driver_opened", "stops_requested", "leave_now", "metric_toggle", "print",
];

/** Runs one read-only query and returns its rows. The SQL is built here from constants and numbers only. */
export async function query(sql, { db, local }) {
  if (!/^[a-z0-9_-]+$/i.test(db)) throw new Error("Invalid database name.");
  if (/["%^&|<>]/.test(sql)) throw new Error("SQL contains a character that is not shell-safe.");
  const where = local ? "--local" : "--remote";
  const command = `npx wrangler@4 d1 execute ${db} ${where} --json --command "${sql.replace(/\s+/g, " ").trim()}"`;
  const { stdout } = await run(command, { maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  const start = stdout.indexOf("[");
  const parsed = JSON.parse(stdout.slice(start));
  return parsed[0]?.results ?? [];
}

const inList = (list) => list.map((n) => `'${n}'`).join(",");

export function buildQueries(days, nowSeconds = Math.floor(Date.now() / 1000)) {
  const since = nowSeconds - days * 86400;
  const since14 = nowSeconds - 14 * 86400;
  const w = `ts BETWEEN ${since} AND 9999999999`;
  return {
    daily: `SELECT date(ts,'unixepoch') AS day, COUNT(DISTINCT session) AS sessions, COUNT(*) AS events
            FROM events WHERE ts BETWEEN ${since14} AND 9999999999 GROUP BY day ORDER BY day`,
    refs: `SELECT COALESCE(ref,'(none)') AS ref, COUNT(DISTINCT session) AS sessions, COUNT(*) AS events,
            COUNT(DISTINCT CASE WHEN event='plan_ok' THEN session END) AS planned,
            datetime(MIN(ts),'unixepoch') AS first_seen, datetime(MAX(ts),'unixepoch') AS last_seen
            FROM events GROUP BY ref ORDER BY MAX(ts) DESC`,
    countries: `SELECT COALESCE(country,'(unknown)') AS country, COUNT(DISTINCT session) AS sessions FROM events WHERE ${w} GROUP BY country ORDER BY sessions DESC LIMIT 20`,
    devices: `SELECT COALESCE(device,'(unknown)') AS device, COUNT(DISTINCT session) AS sessions FROM events WHERE ${w} GROUP BY device ORDER BY sessions DESC`,
    langs: `SELECT COALESCE(lang,'(unknown)') AS lang, COUNT(DISTINCT session) AS sessions FROM events WHERE ${w} GROUP BY lang ORDER BY sessions DESC`,
    features: `SELECT event, COUNT(*) AS uses, COUNT(DISTINCT session) AS sessions FROM events WHERE ${w} GROUP BY event ORDER BY uses DESC`,
    funnel: `SELECT COUNT(DISTINCT CASE WHEN event='page_view' THEN session END) AS page_view,
              COUNT(DISTINCT CASE WHEN event='plan_submitted' THEN session END) AS plan_submitted,
              COUNT(DISTINCT CASE WHEN event='plan_ok' THEN session END) AS plan_ok,
              COUNT(DISTINCT CASE WHEN event IN (${inList(FEATURES)}) THEN session END) AS any_feature
              FROM events WHERE ${w}`,
    uptime: `SELECT ts, ok, ms FROM uptime WHERE ts BETWEEN ${since14} AND 9999999999 ORDER BY ts`,
  };
}

// ---- rendering ----

export function textTable(rows) {
  if (!rows.length) return "  (no data)";
  const cols = Object.keys(rows[0]);
  const cell = (v) => (v === null || v === undefined ? "-" : String(v));
  const widths = cols.map((c) => Math.max(c.length, ...rows.map((r) => cell(r[c]).length)));
  const line = (vals) => "  " + vals.map((v, i) => v.padEnd(widths[i])).join("  ").trimEnd();
  return [line(cols), line(widths.map((w) => "-".repeat(w))), ...rows.map((r) => line(cols.map((c) => cell(r[c]))))].join("\n");
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function htmlTable(rows) {
  if (!rows.length) return "<p><em>No data.</em></p>";
  const cols = Object.keys(rows[0]);
  const head = cols.map((c) => `<th>${esc(c)}</th>`).join("");
  const body = rows.map((r) => `<tr>${cols.map((c) => `<td>${esc(r[c] ?? "-")}</td>`).join("")}</tr>`).join("");
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

export function htmlPage(title, sections) {
  const body = sections.map(([name, rows]) => `<h2>${esc(name)}</h2>${htmlTable(rows)}`).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font:14px system-ui,sans-serif;margin:2rem;color:#111}table{border-collapse:collapse;margin:.5rem 0 1.5rem}
th,td{border:1px solid #ccc;padding:.3rem .7rem;text-align:left}th{background:#f2f2f2}h2{margin-top:2rem}</style></head>
<body><h1>${esc(title)}</h1>\n${body}</body></html>`;
}

function parseArgs(argv) {
  const opts = { db: "spotter-metrics", days: 30, local: false, html: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--db") opts.db = argv[++i];
    else if (a === "--days") opts.days = Number(argv[++i]);
    else if (a === "--local") opts.local = true;
    else if (!a.startsWith("--")) opts.html = a;
    else throw new Error(`Unknown option ${a}`);
  }
  if (!Number.isInteger(opts.days) || opts.days < 1 || opts.days > 365) throw new Error("--days must be 1..365");
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const q = buildQueries(opts.days);
  const names = Object.keys(q);
  const results = await Promise.all(names.map((n) => query(q[n], opts)));
  const data = Object.fromEntries(names.map((n, i) => [n, results[i]]));

  const f = data.funnel[0] ?? {};
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "-");
  const funnel = [
    { step: "page_view", sessions: f.page_view ?? 0, of_previous: "-" },
    { step: "plan_submitted", sessions: f.plan_submitted ?? 0, of_previous: pct(f.plan_submitted, f.page_view) },
    { step: "plan_ok", sessions: f.plan_ok ?? 0, of_previous: pct(f.plan_ok, f.plan_submitted) },
    { step: "any feature", sessions: f.any_feature ?? 0, of_previous: pct(f.any_feature, f.plan_ok) },
  ];
  const uptime = summarizeUptime(data.uptime);

  const sections = [
    ["Sessions per day (last 14 days)", data.daily],
    ["By ref link, all time (first_seen / last_seen are UTC; a ref that never appears was never opened)", data.refs],
    [`Funnel, last ${opts.days} days (sessions that reached each step)`, funnel],
    [`Feature usage, last ${opts.days} days`, data.features],
    [`By country, last ${opts.days} days`, data.countries],
    [`By device, last ${opts.days} days`, data.devices],
    [`By language, last ${opts.days} days`, data.langs],
    ["Uptime per day (keep-warm check every 10 min, last 14 days; latency of successful checks)", uptime],
  ];
  for (const [name, rows] of sections) console.log(`\n${name}\n${textTable(rows)}`);
  if (opts.html) {
    writeFileSync(opts.html, htmlPage("Spotter usage report", sections), "utf8");
    console.log(`\nHTML written to ${opts.html}`);
  }
}

import { fileURLToPath } from "node:url";
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(String(error.message || error));
    process.exit(1);
  });
}
