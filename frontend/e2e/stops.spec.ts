import { expect, planExample, test } from "./helpers";

/** Truck stops near a rest or break, on request, from the recorded OpenStreetMap searches. */

async function openCheckpoints(page: import("@playwright/test").Page) {
  const summary = page.locator("details summary", { hasText: /^Checkpoints/ }).first();
  await summary.click();
  await expect(page.locator(".cp-table__stop").first()).toBeVisible();
}

test.describe("suggested stops", () => {
  test("nothing is asked until the person asks; then the places show in the row and on the map", async ({ page, collected }) => {
    await planExample(page);
    await openCheckpoints(page);
    expect(collected.apiRequests.filter((p) => p === "/api/stops")).toEqual([]);

    const row = page.locator(".cp-table__stop").first();
    await row.getByRole("button", { name: /Find truck stops near/ }).click();
    await expect(row.getByText("Suggested:")).toBeVisible();
    await expect(row.getByText("From OpenStreetMap, within 10 mi (recorded)")).toBeVisible();
    expect(collected.apiRequests.filter((p) => p === "/api/stops")).toHaveLength(1);

    // the places are pins on the map (they show from zoom 9) and the button flies to one
    await expect(page.locator("[data-place-count]")).not.toHaveAttribute("data-place-count", "0");
    await row.getByRole("button", { name: /^Show .* on the map$/ }).first().click();
    await expect(page.locator(".pin--poi").first()).toBeVisible();
    await expect(page.locator(".map--poi-hidden")).toHaveCount(0);
  });

  test("an unreachable service says so and the button tries again", async ({ page }) => {
    let calls = 0;
    await page.route("**/api/stops*", (r) => {
      calls += 1;
      if (calls === 1) {
        return r.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: { code: "upstream_error", message: "x", service: "stops" } }) });
      }
      return r.continue();
    });
    await planExample(page);
    await openCheckpoints(page);
    const row = page.locator(".cp-table__stop").first();
    await row.getByRole("button", { name: /Find truck stops near/ }).click();
    await expect(row.getByText("Couldn't load nearby stops.")).toBeVisible();
    await row.getByRole("button", { name: "Retry" }).click();
    await expect(row.getByText("Suggested:")).toBeVisible();
  });

  test("place names are text, never markup, and extra places expand on request", async ({ page }) => {
    const evil = `<img src=x onerror="window.__xss=1">`;
    await page.route("**/api/stops*", (r) =>
      r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          request: { lat: 0, lon: 0, radius_mi: 10, limit: 12, need: "any" },
          stops: [
            { id: "node/1", kind: "fuel", name: evil, brand: null, lat: 40.7, lon: -105, distance_mi: 1.2, hgv: "yes", hgv_diesel: true, hgv_spaces: null, toilets: null, shower: null, open_24_7: null, osm_url: "https://www.openstreetmap.org/node/1" },
            { id: "node/2", kind: "parking", name: null, brand: null, lat: 40.71, lon: -105, distance_mi: 2.2, hgv: "yes", hgv_diesel: null, hgv_spaces: 12, toilets: null, shower: null, open_24_7: null, osm_url: "https://www.openstreetmap.org/node/2" },
          ],
          total: 2,
          meta: { mode: "live", source: "openstreetmap", attribution: "", generated_at: "2026-12-10T00:00:00Z", timings_ms: {} },
        }),
      }),
    );
    await planExample(page);
    await openCheckpoints(page);
    const row = page.locator(".cp-table__stop").first();
    await row.getByRole("button", { name: /Find truck stops near/ }).click();
    await expect(row.getByText(evil)).toBeVisible();
    await expect(row.getByText("From OpenStreetMap, within 10 mi (recorded)")).toBeVisible();
    await row.getByRole("button", { name: /Show 1 more place/ }).click();
    await expect(row.getByText("Unnamed truck parking")).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  });

  test("no places is not an error", async ({ page }) => {
    await page.route("**/api/stops*", (r) =>
      r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          request: { lat: 0, lon: 0, radius_mi: 10, limit: 12, need: "any" },
          stops: [],
          total: 0,
          meta: { mode: "live", source: "openstreetmap", attribution: "", generated_at: "2026-12-10T00:00:00Z", timings_ms: {} },
        }),
      }),
    );
    await planExample(page);
    await openCheckpoints(page);
    const row = page.locator(".cp-table__stop").first();
    await row.getByRole("button", { name: /Find truck stops near/ }).click();
    await expect(row.getByText("No truck stops found within 10 mi in OpenStreetMap.")).toBeVisible();
  });
});
