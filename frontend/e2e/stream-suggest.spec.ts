import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { DENVER_QUERY, expect, open, test } from "./helpers";

/**
 * The progressive plan (stream of events, mocked here) and the place suggestions.
 * The page asks `/api/plan/stream`; each test decides what the server says and when.
 */

test.use({ streamed: true });

const SHOTS = process.env["SHOTS_DIR"];
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

interface Plan {
  request: { origin: Record<string, unknown>; destination: Record<string, unknown> };
  routes: Array<Record<string, unknown> & { id: string; checkpoints: unknown[] }>;
}

/** The recorded Denver to Salt Lake City plan, cut into the events a streaming server would send. */
async function eventsFor(page: Page): Promise<{ plan: Plan; stages: object[]; preview: object; places: object; routes: object; weather: object[]; alerts: object; final: object }> {
  const res = await page.request.get(`/api/plan?${DENVER_QUERY}`);
  const plan = (await res.json()) as Plan;
  const preview = plan.routes.map((r) => ({ id: r.id, name: r["name"], source: r["source"], distance_mi: r["distance_mi"], duration_s: r["duration_s"], geometry: r["geometry"], arrival_utc: r["arrival_utc"] }));
  return {
    plan,
    stages: ["geocode", "routing", "elevation", "weather", "alerts", "ranking"].map((stage) => ({ type: "stage", stage })),
    preview: { type: "preview", route: { distance_mi: plan.routes[0]!["distance_mi"], duration_s: plan.routes[0]!["duration_s"], geometry: plan.routes[0]!["geometry"] } },
    places: { type: "places", origin: plan.request.origin, destination: plan.request.destination },
    routes: { type: "routes", routes: preview },
    weather: plan.routes.map((r) => ({ type: "route_weather", route_id: r.id, checkpoints: r.checkpoints })),
    alerts: { type: "alerts", nws: { status: "ok", fetched_at: null, alert_count: 0 }, routes: plan.routes.map((r) => ({ route_id: r.id, nws_alerts: [] })) },
    final: { type: "plan", plan },
  };
}

/** Replace the stream request with a stream the test feeds by hand. Everything else goes to the real server. */
async function controlStream(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __ctl?: ReadableStreamDefaultController<Uint8Array>; __push: (o: unknown) => void; __streamUrls: string[] };
    w.__streamUrls = [];
    const enc = new TextEncoder();
    w.__push = (o) => w.__ctl?.enqueue(enc.encode(`${JSON.stringify(o)}\n`));
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (!url.includes("/api/plan/stream")) return real(input, init);
      w.__streamUrls.push(url);
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          w.__ctl = c;
        },
      });
      return Promise.resolve(new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson" } }));
    };
  });
}

const push = (page: Page, o: object) => page.evaluate((x) => (window as unknown as { __push(o: unknown): void }).__push(x), o);

test.describe("progressive plan", () => {
  test("steps, then routes with their weather pending, then the plan; the ranking waits for the plan", async ({ page }, info) => {
    const ev = await eventsFor(page);
    await controlStream(page);
    await open(page);
    await page.getByRole("button", { name: /Denver → Salt Lake City/ }).click();

    // 1. the steps show at once (a quarter second after, so a plan that is back at once never flashes them)
    const steps = page.locator(".loading-steps li");
    await expect(steps).toHaveCount(6);
    await push(page, ev.stages[0]!); // geocode
    await expect(page.locator('.loading-steps li[aria-current="step"]')).toHaveText("Finding the places");
    await expect(page.locator(".card--progress")).toHaveCount(0);

    // 2. the places: the first step is done, the map shows both ends
    await push(page, ev.places);
    await push(page, ev.stages[1]!); // routing
    await expect(steps.nth(0)).toHaveClass(/is-done/);
    await expect(page.locator('.loading-steps li[aria-current="step"]')).toHaveText("Finding routes");
    await expect(page.locator(".map .pin--origin")).toHaveCount(1);

    // 2b. the first route the router found is on the map before the others are looked for
    const paths = page.locator(".map .leaflet-overlay-pane path");
    const before = await paths.count();
    await push(page, ev.preview);
    await expect.poll(() => paths.count()).toBeGreaterThan(before);
    await expect(page.locator(".card--progress")).toHaveCount(0);

    // 3. the routes: on the map and in the list, with the weather still to come; the ranking is a placeholder
    await push(page, ev.routes);
    await expect(page.locator(".card--progress")).toHaveCount(ev.plan.routes.length);
    await expect(page.locator(".card--progress").first()).toContainText("Reading the weather…");
    await expect(page.getByText("Ranking routes…")).toBeVisible();
    await expect(page.locator("#results-headline")).toHaveCount(0);
    await expect(page.locator(".tag--recommended")).toHaveCount(0);
    await push(page, ev.stages[2]!); // elevation
    await expect(page.locator('.loading-steps li[aria-current="step"]')).toHaveText("Reading road elevation");
    await push(page, ev.stages[3]!); // weather
    await expect(page.locator('.loading-steps li[aria-current="step"]')).toHaveText("Reading the weather along the routes");
    await expect(steps.nth(2)).toHaveClass(/is-done/);
    await shot(page, `tracker-${info.project.name}`);

    // 4. the weather of one route: its checkpoints are on the map and its card says so
    await push(page, ev.weather[0]!);
    await expect(page.locator(".card--progress").first()).toContainText(/\d+ checkpoints? · worst/);
    await expect(page.locator(".card--progress").nth(1)).toContainText("Reading the weather…");
    await expect(page.locator("#results-headline")).toHaveCount(0);

    // 5. the plan: the single source of truth takes over, the provisional pieces go away
    for (const w of ev.weather.slice(1)) await push(page, w);
    await push(page, ev.stages[4]!); // alerts
    await expect(page.locator('.loading-steps li[aria-current="step"]')).toHaveText("Checking weather alerts");
    await push(page, ev.alerts);
    await push(page, ev.stages[5]!); // ranking
    await expect(page.locator('.loading-steps li[aria-current="step"]')).toHaveText("Ranking the routes");
    await expect(page.locator("#results-headline")).toHaveCount(0); // never a provisional recommendation
    await push(page, ev.final);
    await expect(page.locator("#results-headline")).toBeVisible();
    await expect(page.locator(".card--progress")).toHaveCount(0);
    await expect(page.locator(".loading-steps")).toHaveCount(0);
    await expect(page.locator(".tag--recommended")).toHaveCount(1);
    await expect(page.locator(".map .pin--origin")).toHaveCount(1); // the plan's own pin, the provisional one is gone
    // the request is the same query the address carries
    const urls = await page.evaluate(() => (window as unknown as { __streamUrls: string[] }).__streamUrls);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("origin=Denver%2C%20CO");
  });

  test("an error event ends the loading and shows its message under the field", async ({ page }) => {
    const ev = await eventsFor(page);
    await controlStream(page);
    await open(page);
    await page.getByRole("button", { name: /Denver → Salt Lake City/ }).click();
    await push(page, ev.stages[0]!);
    await push(page, ev.places);
    await push(page, ev.routes);
    await expect(page.locator(".card--progress").first()).toBeVisible();
    await push(page, { type: "error", status: 502, error: { code: "upstream_error", service: "weather", message: "The weather service is not available right now. Please try again later." } });
    await expect(page.getByRole("alert")).toContainText(/weather service/i);
    await expect(page.locator(".card--progress")).toHaveCount(0);
    await expect(page.locator(".loading-steps")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test("a busy server says so in plain words and offers to try again", async ({ page }) => {
    await controlStream(page);
    await open(page);
    await page.getByRole("button", { name: /Denver → Salt Lake City/ }).click();
    await expect(page.locator(".loading-steps li")).toHaveCount(6); // the request is open: the stream can be fed
    await push(page, { type: "error", status: 503, error: { code: "busy", message: "The server is busy planning other trips. Please try again in a few seconds." } });
    await expect(page.getByRole("alert")).toContainText("The server is busy planning other trips. Please try again in a few seconds.");
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await page.getByRole("alert").scrollIntoViewIfNeeded();
    await shot(page, "busy-en");
  });

  test("a stream that dies falls back to the plain endpoint and the plan still arrives", async ({ page }) => {
    await page.route("**/api/plan/stream*", (r) => r.abort("failed"));
    await open(page);
    await page.getByRole("button", { name: /Denver → Salt Lake City/ }).click();
    await expect(page.locator("#results-headline")).toBeVisible();
  });

  test("a server that has no stream (404) falls back once and is not asked again", async ({ page, collected }) => {
    await page.route("**/api/plan/stream*", (r) => r.fulfill({ status: 404, json: { error: { code: "not_found", message: "Not found." } } }));
    await open(page);
    await page.getByRole("button", { name: /Denver → Salt Lake City/ }).click();
    await expect(page.locator("#results-headline")).toBeVisible();
    await page.getByRole("button", { name: "Edit trip" }).click();
    await page.getByRole("button", { name: "Find routes" }).click();
    await expect.poll(() => collected.apiRequests.filter((p) => p === "/api/plan").length).toBe(2);
    expect(collected.apiRequests.filter((p) => p === "/api/plan/stream").length).toBeLessThanOrEqual(1);
  });

  test("a plan that arrives whole in one answer (a cached trip) shows the result and never the steps", async ({ page }) => {
    const ev = await eventsFor(page);
    const body = [...ev.stages, ev.places, ev.routes, ...ev.weather, ev.alerts, ev.final, { type: "done" }].map((o) => JSON.stringify(o)).join("\n") + "\n";
    await page.route("**/api/plan/stream*", (r) => r.fulfill({ status: 200, contentType: "application/x-ndjson", body }));
    await open(page);
    await page.getByRole("button", { name: /Denver → Salt Lake City/ }).click();
    await expect(page.locator("#results-headline")).toBeVisible();
    await expect(page.locator(".card--progress")).toHaveCount(0);
    await expect(page.locator(".tag--recommended")).toHaveCount(1);
  });

  test("the real server's stream (skipped when the server has none): no fallback, same plan", async ({ page, collected }) => {
    const probe = await page.request.get(`/api/plan/stream?${DENVER_QUERY}`);
    test.skip(probe.status() === 404, "this server has no /api/plan/stream");
    await open(page);
    await page.getByRole("button", { name: /Denver → Salt Lake City/ }).click();
    await expect(page.locator("#results-headline")).toBeVisible();
    await expect(page.locator(".tag--recommended")).toHaveCount(1);
    expect(collected.apiRequests.filter((p) => p === "/api/plan")).toEqual([]);
    expect(collected.apiRequests).toContain("/api/plan/stream");
  });

  test("a shared link runs through the stream too", async ({ page }) => {
    const ev = await eventsFor(page);
    const body = [ev.places, ev.routes, ev.final, { type: "done" }].map((o) => JSON.stringify(o)).join("\n") + "\n";
    await page.route("**/api/plan/stream*", (r) => r.fulfill({ status: 200, contentType: "application/x-ndjson", body }));
    await open(page, DENVER_QUERY);
    await expect(page.locator("#results-headline")).toBeVisible();
  });
});

/** The app in live mode (picked places go as coordinates), with the stream answering what the test says. */
async function liveMode(page: Page): Promise<{ requested: string[] }> {
  const requested: string[] = [];
  const cfg = (await (await page.request.get("/api/config")).json()) as Record<string, unknown>;
  await page.route("**/api/config", (r) => r.fulfill({ json: { ...cfg, mode: "live" } }));
  const ev = await eventsFor(page);
  const ask = (url: string) => requested.push(new URL(url).search);
  await page.route("**/api/plan/stream*", (r) => {
    ask(r.request().url());
    const q = new URL(r.request().url()).searchParams;
    const named = (p: Record<string, unknown>, text: string | null) => {
      if (!text || !/^-?\d/.test(text)) return p;
      const [lat, lon] = text.split(",").map(Number);
      return { ...p, query: text, label: text.replace(",", ", "), lat, lon };
    };
    const plan = { ...ev.plan, request: { ...ev.plan.request, origin: named(ev.plan.request.origin, q.get("origin")), destination: named(ev.plan.request.destination, q.get("destination")) } };
    const body = [{ type: "plan", plan }, { type: "done" }].map((o) => JSON.stringify(o)).join("\n") + "\n";
    return r.fulfill({ status: 200, contentType: "application/x-ndjson", body });
  });
  return { requested };
}

test.describe("place suggestions", () => {
  test("the list is read on the first focus only, never at load", async ({ page }) => {
    const files: string[] = [];
    page.on("request", (r) => {
      if (/places-us.*\.tsv/.test(r.url())) files.push(r.url());
    });
    await open(page);
    await expect(page.getByRole("button", { name: "Find routes" })).toBeVisible();
    await page.waitForTimeout(500);
    expect(files).toHaveLength(0);
    await page.getByLabel("Origin").focus();
    await expect.poll(() => files.length).toBe(1);
    await page.getByLabel("Destination").focus();
    await page.waitForTimeout(300);
    expect(files).toHaveLength(1);
  });

  test("typing shows ranked suggestions; the keyboard picks one without submitting", async ({ page, collected }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "Find routes" })).toBeEnabled(); // the form takes input only once the page has its settings
    const origin = page.getByLabel("Origin");
    await origin.fill("");
    await origin.pressSequentially("spok");
    const list = page.getByRole("listbox", { name: "Suggested places" });
    await expect(list).toBeVisible();
    await expect(page.locator(".suggest__option").first()).toHaveText("Spokane, WA");
    await expect(origin).toHaveAttribute("role", "combobox");
    await expect(origin).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#field-origin-live, [role=status]").filter({ hasText: /suggestions?\./ })).toHaveCount(1);

    await origin.press("ArrowDown");
    const first = page.locator(".suggest__option").first();
    await expect(first).toHaveAttribute("aria-selected", "true");
    await expect(origin).toHaveAttribute("aria-activedescendant", (await first.getAttribute("id")) ?? "");
    await origin.press("Enter");
    await expect(origin).toHaveValue("Spokane, WA");
    await expect(list).toBeHidden();
    await expect(origin).toHaveAttribute("aria-expanded", "false");
    expect(collected.apiRequests.filter((p) => p.startsWith("/api/plan"))).toEqual([]);
  });

  test('"city st" and population ranking; Escape closes; Up wraps to the last option', async ({ page }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "Find routes" })).toBeEnabled(); // the form takes input only once the page has its settings
    const origin = page.getByLabel("Origin");
    await origin.fill("");
    await origin.pressSequentially("spring");
    const options = page.locator(".suggest__option");
    await expect(options.first()).toHaveText("Springfield, MO");
    await origin.press("ArrowUp");
    await expect(options.last()).toHaveAttribute("aria-selected", "true");
    await origin.press("Escape");
    await expect(page.getByRole("listbox")).toBeHidden();
    await origin.fill("");
    await origin.pressSequentially("springfield il");
    await expect(options).toHaveText(["Springfield, IL"]);
  });

  test("a mouse click picks and the destination works the same way", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "Find routes" })).toBeEnabled(); // the form takes input only once the page has its settings
    const dest = page.getByLabel("Destination");
    await dest.fill("");
    await dest.pressSequentially("salt la");
    await page.getByRole("option", { name: "Salt Lake City, UT" }).click();
    await expect(dest).toHaveValue("Salt Lake City, UT");
    await expect(dest).toBeFocused();
  });

  test("free text still works: no suggestion, Enter submits what was typed", async ({ page, collected }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "Find routes" })).toBeEnabled(); // the form takes input only once the page has its settings
    const origin = page.getByLabel("Origin");
    await origin.fill("");
    await origin.pressSequentially("Zzyzx Road, Nowhere");
    await expect(page.getByRole("listbox")).toBeHidden();
    await expect(page.locator('[role="status"]').filter({ hasText: "No suggestions" })).toHaveCount(1);
    await page.getByLabel("Destination").fill("Denver, CO");
    await page.getByRole("button", { name: "Find routes" }).click();
    await expect.poll(() => collected.apiRequests.filter((p) => p.startsWith("/api/plan")).length).toBeGreaterThan(0);
  });

  test("a picked place goes to the server as coordinates and comes back with its name", async ({ page }) => {
    const { requested } = await liveMode(page);
    await open(page);
    await expect(page.getByRole("button", { name: "Find routes" })).toBeEnabled();
    const origin = page.getByLabel("Origin");
    const dest = page.getByLabel("Destination");
    await origin.fill("");
    await origin.pressSequentially("seatt");
    await page.getByRole("option", { name: "Seattle, WA" }).click();
    await dest.fill("");
    await dest.pressSequentially("spokane");
    await page.getByRole("option", { name: "Spokane, WA" }).click();
    await page.getByRole("button", { name: "Find routes" }).click();
    await expect(page.locator("#results-headline")).toBeVisible();
    expect(requested).toHaveLength(1);
    const q = new URLSearchParams(requested[0]);
    expect(q.get("origin")).toMatch(/^47\.\d+,-122\.\d+$/);
    expect(q.get("destination")).toMatch(/^47\.\d+,-117\.\d+$/);
    // the page, the address and the history keep the names
    await expect(page.locator(".summary__places")).toContainText("Seattle, WA");
    await expect(page.locator(".summary__places")).toContainText("Spokane, WA");
    expect(new URL(page.url()).searchParams.get("origin")).toBe("Seattle, WA");
  });

  test("a place that was picked and then edited goes as the text", async ({ page }) => {
    const { requested } = await liveMode(page);
    await open(page);
    await expect(page.getByRole("button", { name: "Find routes" })).toBeEnabled();
    const origin = page.getByLabel("Origin");
    await origin.fill("");
    await origin.pressSequentially("seatt");
    await page.getByRole("option", { name: "Seattle, WA" }).click();
    await origin.pressSequentially(" 98101");
    await page.getByLabel("Destination").fill("Spokane, WA");
    await page.getByRole("button", { name: "Find routes" }).click();
    await expect.poll(() => requested.length).toBe(1);
    expect(new URLSearchParams(requested[0]).get("origin")).toBe("Seattle, WA 98101");
  });

  test("360 px: the list fits the screen, no sideways scroll", async ({ page }, info) => {
    test.skip(info.project.name !== "mobile", "narrow screens only");
    await open(page);
    await expect(page.getByRole("button", { name: "Find routes" })).toBeEnabled(); // the form takes input only once the page has its settings
    const origin = page.getByLabel("Origin");
    await origin.fill("");
    await origin.pressSequentially("san");
    const list = page.getByRole("listbox");
    await expect(list).toBeVisible();
    const box = (await list.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(360);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const option = (await page.locator(".suggest__option").first().boundingBox())!;
    expect(option.height).toBeGreaterThanOrEqual(40);
  });
});

test.describe("shots", () => {
  test.skip(!SHOTS, "set SHOTS_DIR to take the screenshots");
  for (const lang of ["en", "es"] as const) {
    for (const [name, size] of [["1440", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]] as const) {
      test(`tracker and autocomplete ${lang} ${name}`, async ({ page }, info) => {
        test.skip(info.project.name !== "desktop", "one project drives both sizes");
        await page.setViewportSize(size);
        const ev = await eventsFor(page);
        await controlStream(page);
        await page.goto(`/?lang=${lang}`);
        const origin = page.getByLabel(lang === "en" ? "Origin" : "Origen");
        await origin.fill("");
        await origin.pressSequentially("san");
        await expect(page.getByRole("listbox")).toBeVisible();
        await origin.press("ArrowDown");
        await shot(page, `autocomplete-${lang}-${name}`);
        await origin.press("Escape");
        await page.getByRole("button", { name: /Denver → Salt Lake City/ }).click();
        await expect(page.locator(".loading-steps li")).toHaveCount(6); // the request is open: the stream can be fed
        await push(page, ev.places);
        await push(page, ev.routes);
        await push(page, ev.stages[3]!);
        await push(page, ev.weather[0]!);
        await expect(page.locator(".card--progress").first()).toContainText(/\d/);
        await page.waitForTimeout(800);
        await page.locator(".loading-steps").evaluate((e) => e.scrollIntoView({ block: "center" }));
        await shot(page, `tracker-${lang}-${name}`);
        await page.locator(".card--progress").first().evaluate((e) => e.scrollIntoView({ block: "center" }));
        await shot(page, `routes-${lang}-${name}`);
      });
    }
  }
});
