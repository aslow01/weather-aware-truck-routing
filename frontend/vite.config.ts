import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { localToUtcMs } from "./src/lib/zoneMath.ts";

/**
 * Development without the backend.
 *
 * `VITE_MOCK_API=1 npm run dev` (or `npm run dev:mock`) answers `/api/*` from `dev-samples/`. Dev server only;
 * nothing of this reaches the production bundle. Otherwise `/api` is proxied to Django on 127.0.0.1:8000.
 *
 * The plan sample is chosen from the form so every state can be reached by hand:
 *
 * | Typed in the form                       | Answer                                              |
 * | --------------------------------------- | --------------------------------------------------- |
 * | anything                                | `plan.json` (3 routes, all five levels)             |
 * | destination contains `ogden`            | `plan-two-routes.json`                              |
 * | destination contains `blizzard`         | `plan-no-travel.json` (every route has No Travel)   |
 * | origin contains `los angeles`           | `plan-long-trip.json` (runs past +48 h)             |
 * | origin contains `xss`                   | `plan-xss.json` (hostile text in API strings)       |
 * | origin contains `atlantis`              | 503 `fixture_missing`                               |
 * | origin contains `nowhere`               | 422 `location_not_found` under Origin               |
 * | origin contains `same`                  | 422 `same_location` under both fields               |
 * | origin contains `noroute`               | 422 `route_not_found`                               |
 * | origin contains `down`                  | 502 `upstream_error`                                |
 * | origin contains `broken`                | 500 `internal_error`                                |
 * | origin contains `many` and interval 10  | 422 `too_many_checkpoints` under the interval       |
 * | origin contains `heatfail`              | the plan works, `/api/heatmap` answers 502          |
 *
 * Times in the samples are shifted to the requested departure; the weight and interval are echoed but the
 * risk levels are not recomputed (the e2e suite runs against Django for that).
 */
function mockApi(): Plugin {
  const dir = resolve(import.meta.dirname, "dev-samples");
  const read = (name: string): unknown => JSON.parse(readFileSync(resolve(dir, name), "utf8"));
  const SAMPLE_DEPARTURE_UTC = Date.parse("2026-12-10T23:00:00Z");
  const ISO_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

  function shift(node: unknown, delta: number): unknown {
    if (typeof node === "string") {
      return ISO_Z.test(node) ? new Date(Date.parse(node) + delta).toISOString().replace(".000Z", "Z") : node;
    }
    if (Array.isArray(node)) return node.map((x) => shift(x, delta));
    if (node && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node)) out[k] = k === "generated_at" || k === "now_utc" ? v : shift(v, delta);
      return out;
    }
    return node;
  }

  function send(res: ServerResponse, status: number, body: unknown, delayMs = 0): void {
    const text = JSON.stringify(body);
    setTimeout(() => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(text);
    }, delayMs);
  }

  function pick(q: URLSearchParams): { status: number; file: string } {
    const o = (q.get("origin") ?? "").toLowerCase();
    const d = (q.get("destination") ?? "").toLowerCase();
    if (o.includes("atlantis")) return { status: 503, file: "error-fixture-missing.json" };
    if (o.includes("nowhere")) return { status: 422, file: "error-location-not-found.json" };
    if (o.includes("same")) return { status: 422, file: "error-same-location.json" };
    if (o.includes("noroute")) return { status: 422, file: "error-route-not-found.json" };
    if (o.includes("down")) return { status: 502, file: "error-upstream.json" };
    if (o.includes("broken")) return { status: 500, file: "error-internal.json" };
    if (o.includes("many") && q.get("interval_mi") === "10") return { status: 422, file: "error-too-many-checkpoints.json" };
    if (d.includes("ogden")) return { status: 200, file: "plan-two-routes.json" };
    if (d.includes("blizzard")) return { status: 200, file: "plan-no-travel.json" };
    if (o.includes("los angeles")) return { status: 200, file: "plan-long-trip.json" };
    if (o.includes("xss")) return { status: 200, file: "plan-xss.json" };
    return { status: 200, file: "plan.json" };
  }

  function planBody(q: URLSearchParams, file: string): unknown {
    const sample = read(file) as unknown as { request: Record<string, unknown> & { origin: { query: string }; destination: { query: string } }; heatmap_query: string };
    const tz = q.get("tz") ?? "America/Denver";
    const dep = q.get("departure") ?? "2026-12-10T16:00";
    const depMs = localToUtcMs(dep, tz) ?? SAMPLE_DEPARTURE_UTC;
    const sampleDep = Date.parse(String(sample.request["departure_utc"]));
    const delta = depMs - sampleDep;
    const body = shift(sample, delta) as typeof sample;
    body.request = {
      ...body.request,
      origin: { ...body.request.origin, query: q.get("origin") ?? body.request.origin.query },
      destination: { ...body.request.destination, query: q.get("destination") ?? body.request.destination.query },
      departure_local: dep,
      tz,
      departure_utc: new Date(depMs).toISOString().replace(".000Z", "Z"),
      weight_lb: Number(q.get("weight_lb") ?? 35000),
      interval_mi: Number(q.get("interval_mi") ?? 25),
      scenario: q.get("scenario") === "demo" ? "demo" : "live",
    };
    const heat = new URLSearchParams();
    for (const k of ["origin", "destination", "departure", "tz", "weight_lb"]) heat.set(k, q.get(k) ?? "");
    if (q.get("scenario") === "demo") heat.set("scenario", "demo");
    body.heatmap_query = [...heat.entries()].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
    return body;
  }

  function handle(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? "/", "http://mock.local");
    const path = url.pathname.replace(/^\/api/, "") || "/";
    const q = url.searchParams;
    if (req.method !== "GET") {
      return send(res, 405, { error: { code: "method_not_allowed", message: "Method not allowed." } });
    }
    if (path === "/health") return send(res, 200, { status: "ok", mode: "fixture" });
    if (path === "/config") return send(res, 200, read("config.json"), 150);
    if (path === "/plan") {
      const { status, file } = pick(q);
      if (status !== 200) {
        const err = read(file) as { error: { fields?: Record<string, string> } };
        if (file === "error-location-not-found.json" && err.error.fields) {
          err.error.fields["origin"] = `We could not find "${q.get("origin") ?? ""}". Try "City, ST" or "lat, lon".`;
        }
        return send(res, status, err, 400);
      }
      return send(res, 200, planBody(q, file), 700);
    }
    if (path === "/heatmap") {
      if ((q.get("origin") ?? "").toLowerCase().includes("heatfail")) return send(res, 502, read("error-heatmap.json"), 400);
      const dep = q.get("departure") ?? "2026-12-10T16:00";
      const depMs = localToUtcMs(dep, q.get("tz") ?? "America/Denver") ?? SAMPLE_DEPARTURE_UTC;
      const body = shift(read("heatmap.json"), depMs - SAMPLE_DEPARTURE_UTC) as Record<string, unknown>;
      body["tz"] = q.get("tz") ?? "America/Denver";
      return send(res, 200, body, 900);
    }
    return send(res, 404, { error: { code: "not_found", message: "Not found." } });
  }

  return {
    name: "spotter-mock-api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/api", (req, res) => handle(req, res));
    },
  };
}

export default defineConfig(({ mode }) => {
  const mock = process.env["VITE_MOCK_API"] === "1" || mode === "mock";
  return {
    plugins: [react(), ...(mock ? [mockApi()] : [])],
    server: {
      port: 5173,
      proxy: mock ? undefined : { "/api": { target: "http://127.0.0.1:8000", changeOrigin: false } },
    },
    build: {
      outDir: "dist",
      sourcemap: false,
      chunkSizeWarningLimit: 600,
    },
    test: {
      environment: "node",
      include: ["src/**/*.test.ts"],
    },
  };
});
