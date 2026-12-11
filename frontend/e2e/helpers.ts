import { expect, test as base, type Page } from "@playwright/test";

/**
 * Shared by the specs that follow plan.spec.ts (that spec keeps its own copy).
 * Every test fails on a console error, a page error or a CSP violation, and on any request to a host other than the
 * app itself and the (intercepted) tile host.
 */

export const TILE_HOST = "tile.openstreetmap.org";
export const APP_HOST = process.env["E2E_HOST"] ?? "127.0.0.1:8765";
const BLANK_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mPcv2L9fwAHXQLBmGZ0UQAAAABJRU5ErkJggg==",
  "base64",
);

export interface Collected {
  problems: string[];
  hosts: Set<string>;
  apiRequests: string[];
}

/**
 * `streamed`: false (the default) answers `/api/plan/stream` with a 404, so the page plans through the plain endpoint
 * these specs were written for (their routes and counters read `/api/plan`), whatever the server can do.
 * stream-suggest.spec.ts turns it on.
 */
export const test = base.extend<{ collected: Collected; streamed: boolean; plainPlans: void }>({
  streamed: [false, { option: true }],
  plainPlans: [
    async ({ page, streamed }, use) => {
      if (!streamed) await page.route("**/api/plan/stream*", (r) => r.fulfill({ status: 404, json: { error: { code: "not_found", message: "Not found." } } }));
      await use();
    },
    { auto: true },
  ],
  collected: async ({ page }, use) => {
    const collected: Collected = { problems: [], hosts: new Set(), apiRequests: [] };
    page.on("console", (m) => {
      if (m.type() === "error" && !/^Failed to load resource: the server responded with a status of [45]\d\d/.test(m.text())) {
        collected.problems.push(`console.error: ${m.text()}`);
      }
    });
    page.on("pageerror", (e) => collected.problems.push(`pageerror: ${e.message}`));
    page.on("request", (r) => {
      const u = new URL(r.url());
      collected.hosts.add(u.host);
      if (u.pathname.startsWith("/api/")) collected.apiRequests.push(u.pathname);
    });
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (e) => {
        console.error(`securitypolicyviolation: ${e.violatedDirective} ${e.blockedURI}`);
      });
    });
    await page.route(`**/${TILE_HOST}/**`, (r) => r.fulfill({ status: 200, contentType: "image/png", body: BLANK_PNG }));
    await use(collected);
    expect(collected.problems, "console errors, page errors or CSP violations").toEqual([]);
    for (const h of collected.hosts) expect([APP_HOST, TILE_HOST]).toContain(h);
  },
});

export { expect };

export const DENVER_QUERY =
  "origin=Denver%2C%20CO&destination=Salt%20Lake%20City%2C%20UT&departure=2026-12-10T09:00&tz=America%2FDenver&weight_lb=35000&interval_mi=25";

export async function open(page: Page, query = ""): Promise<void> {
  await page.goto(`/${query ? `?${query}` : ""}`);
}

export async function planExample(page: Page, label: RegExp = /Denver → Salt Lake City/): Promise<void> {
  await open(page);
  await expect(page.getByRole("button", { name: label })).toBeEnabled();
  await page.getByRole("button", { name: label }).click();
  await expect(page.locator("#results-headline")).toBeVisible();
}

/** The same plan with the snow at one more checkpoint of Route B raised to Severe (what a forecast update looks like). */
export function worsen(plan: Record<string, unknown>): Record<string, unknown> {
  const copy = structuredClone(plan) as { routes: Array<{ id: string; checkpoints: Array<{ level: string; levels: Record<string, string>; weather: Record<string, number> }> }> };
  const b = copy.routes.find((r) => r.id === "B");
  // the first checkpoint that is not Severe yet (in the fixture the first ones already are)
  const cp = b?.checkpoints.find((c) => c.level !== "severe" && c.level !== "no_travel");
  if (cp) {
    cp.level = "severe";
    cp.levels["snow"] = "severe";
    cp.weather["snow_in_hr"] = 2.4;
  }
  return copy as unknown as Record<string, unknown>;
}
