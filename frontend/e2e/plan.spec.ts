import { expect, test as base, type Page } from "@playwright/test";

/**
 * End-to-end tests, run against Django in fixture mode (see playwright.config.ts).
 * Every test fails on a console error, a page error or a CSP violation, and on any request to a host other
 * than the app itself and the (intercepted) tile host.
 */

const TILE_HOST = "tile.openstreetmap.org";
const APP_HOST = process.env["E2E_HOST"] ?? "127.0.0.1:8765";
const BLANK_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mPcv2L9fwAHXQLBmGZ0UQAAAABJRU5ErkJggg==",
  "base64",
);

const CANONICAL_URL =
  "origin=Denver%2C%20CO&destination=Salt%20Lake%20City%2C%20UT&departure=2026-12-10T09:00&tz=America%2FDenver&weight_lb=35000&interval_mi=25";

interface Collected {
  problems: string[];
  hosts: Set<string>;
  apiRequests: string[];
}

const test = base.extend<{ collected: Collected }>({
  collected: async ({ page }, use) => {
    const collected: Collected = { problems: [], hosts: new Set(), apiRequests: [] };
    page.on("console", (m) => {
      // The browser logs every 4xx/5xx answer as a console error; the error-path tests expect those on purpose.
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

/** The client clock comes from /api/config (frozen in fixture mode), never from the browser. */
async function open(page: Page, query = ""): Promise<void> {
  await page.goto(`/${query ? `?${query}` : ""}`);
}

async function planExample(page: Page): Promise<void> {
  await open(page);
  await expect(page.getByRole("button", { name: "Find routes" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Denver → Salt Lake City/ })).toBeEnabled();
  await page.getByRole("button", { name: /Denver → Salt Lake City/ }).click();
  await expect(page.locator("#results-headline")).toBeVisible();
}

test.describe("plan", () => {
  test("form defaults, typing sends nothing, the chip builds the canonical query", async ({ page, collected }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "Find routes" })).toBeVisible();
    await page.getByLabel("Origin").fill("Den");
    expect(collected.apiRequests.filter((p) => p !== "/api/config")).toEqual([]);
    await page.getByLabel("Origin").fill("");
    await page.getByRole("button", { name: /Denver → Salt Lake City/ }).click();
    await expect(page.locator("#results-headline")).toBeVisible();
    expect(page.url()).toContain(CANONICAL_URL);
    await page.getByRole("button", { name: "Edit trip" }).click();
    await expect(page.getByLabel("Time zone (for departure and all times shown)")).toHaveValue("America/Denver");
    await expect(page.getByLabel("Load weight")).toHaveValue("35,000");
    await expect(page.getByLabel("25 mi")).toBeChecked();
  });

  test("results: cards, labels, markers, legend, attribution, notes", async ({ page }) => {
    await planExample(page);
    const cards = page.locator("article.card");
    const n = await cards.count();
    expect(n).toBeGreaterThanOrEqual(2);
    expect(n).toBeLessThanOrEqual(3);
    await expect(page.locator(".tag--recommended")).toHaveCount(1);
    await expect(page.locator(".banner__reason")).not.toBeEmpty();
    await expect(page.getByText(/^From\s*Denver/)).toBeVisible();
    await expect(page.getByText(/Departs .* \(America\/Denver\)/)).toBeVisible();
    await expect(page.locator("path.route-line")).toHaveCount(n);
    await expect(page.locator(".route-label")).toHaveCount(n);
    const counts = await page.locator("article.card").evaluateAll((els) =>
      els.map((e) => Number(/Checkpoints \((\d+)\)/.exec(e.textContent ?? "")?.[1] ?? 0)),
    );
    const total = counts.reduce((a, b) => a + b, 0);
    await expect(page.getByRole("region", { name: "Route map" })).toHaveAttribute("data-marker-count", String(total));
    for (const level of ["Low", "Moderate", "High", "Severe", "No Travel"]) {
      await expect(page.getByRole("list", { name: "Risk scale" }).getByText(level, { exact: true })).toBeVisible();
    }
    await expect(page.getByText("© OpenStreetMap contributors", { exact: false }).first()).toBeVisible();
    await expect(page.getByText("Weather: Open-Meteo.com").first()).toBeVisible();
    await expect(page.getByText("Demo mode: recorded routes and synthetic weather. No live data.")).toBeVisible();
    await expect(page.getByText(/ETAs assume a driver who starts with full hours/)).toBeVisible();
  });

  test("ten-second test: the answer is on screen and focused", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await planExample(page);
    const headline = page.locator("#results-headline");
    await expect(headline).toBeFocused();
    const vh = page.viewportSize()?.height ?? 768;
    for (const loc of [headline, page.locator(".banner__reason"), page.locator(".banner__facts"), page.locator("article.card .card__title").first()]) {
      const box = await loc.boundingBox();
      expect(box, "element is rendered").not.toBeNull();
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(vh);
    }
  });

  test("hover does not select, click does", async ({ page }) => {
    await planExample(page);
    const aSelect = page.getByRole("button", { name: "Show Route A on the map" });
    const before = await aSelect.getAttribute("aria-pressed");
    await aSelect.hover();
    expect(await aSelect.getAttribute("aria-pressed")).toBe(before);
    await aSelect.click();
    await expect(aSelect).toHaveAttribute("aria-pressed", "true");
  });

  test("checkpoint popup from the table, Esc returns focus to the Mile button", async ({ page }) => {
    await planExample(page);
    const recommended = page.locator("article.card", { has: page.locator(".tag--recommended") });
    await recommended.getByText(/^Checkpoints \(/).click();
    const mile = recommended.locator(".cp-table .link-btn").nth(2);
    await mile.focus();
    await page.keyboard.press("Enter");
    const popup = page.locator(".cp-popup");
    await expect(popup).toBeVisible();
    await expect(popup).toContainText("ETA");
    await expect(popup).toContainText("Forecast hour");
    await page.keyboard.press("Escape");
    await expect(popup).toBeHidden();
    await expect(mile).toBeFocused();
  });

  test("the example chips are on the first screen", async ({ page }) => {
    await open(page);
    const vh = page.viewportSize()?.height ?? 0;
    for (const chip of await page.locator(".chip").all()) {
      const box = await chip.boundingBox();
      expect((box?.y ?? vh) + (box?.height ?? 0)).toBeLessThanOrEqual(vh);
    }
    await expect(page.getByText("Demo mode: only these trips are recorded.")).toBeVisible();
  });

  test("route labels stay inside the map and do not overlap", async ({ page }) => {
    await planExample(page);
    await page.waitForTimeout(1500); // let the fit animation end: labels are laid out when the view settles
    const map = await page.locator(".map").boundingBox();
    const boxes = (
      await page.locator(".route-label").evaluateAll((els) =>
        els
          .filter((e) => getComputedStyle(e).visibility !== "hidden")
          .map((e) => {
            const r = e.getBoundingClientRect();
            return { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom };
          }),
      )
    );
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    for (const b of boxes) {
      expect(b.x0).toBeGreaterThanOrEqual((map?.x ?? 0) - 0.5);
      expect(b.x1).toBeLessThanOrEqual((map?.x ?? 0) + (map?.width ?? 0) + 0.5);
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlap = a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
        expect(overlap, `labels ${i} and ${j} overlap`).toBe(false);
      }
    }
  });

  test("a stop is a row in the table and a marker on the map", async ({ page }) => {
    await planExample(page);
    const recommended = page.locator("article.card", { has: page.locator(".tag--recommended") });
    await expect(recommended.locator(".card__stops")).toContainText("Includes 1 break");
    await recommended.getByText(/^Checkpoints \(/).click();
    await expect(recommended.locator("tr.cp-table__stop")).toHaveCount(1);
    await expect(recommended.locator("tr.cp-table__stop")).toContainText(/Break 30\s*min · .* · mile \d/);
    await expect(page.locator(".pin--stop")).toHaveCount(1);
  });

  test("the popup close button is not covered by the map controls", async ({ page }) => {
    await planExample(page);
    await page.waitForTimeout(1500); // let the fit animation end, or it cancels the popup's pan
    const recommended = page.locator("article.card", { has: page.locator(".tag--recommended") });
    await recommended.getByText(/^Checkpoints \(/).click();
    await recommended.locator(".cp-table .link-btn").nth(3).click();
    await expect(page.locator(".cp-popup")).toBeVisible();
    await page.waitForTimeout(1200); // the popup pans the map into view
    const close = page.locator(".leaflet-popup-close-button");
    const box = await close.boundingBox();
    expect(box).not.toBeNull();
    const covered = await close.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !(top === el || el.contains(top));
    });
    expect(covered, "something sits over the close button").toBe(false);
  });

  test("slider by keyboard, layer switch, no network", async ({ page, collected }) => {
    await planExample(page);
    const slider = page.getByRole("slider", { name: "Forecast hour" });
    await expect(slider).toBeEnabled();
    const before = collected.apiRequests.length;
    await slider.focus();
    await page.keyboard.press("Home");
    for (let i = 0; i < 4; i++) await page.keyboard.press("PageUp");
    await expect(page.getByText(/^\+24 h after departure/)).toBeVisible();
    expect(await slider.getAttribute("aria-valuetext")).toContain("Worst in corridor");
    await page.getByRole("radio", { name: "Wind" }).check();
    await page.getByRole("radio", { name: "Snow" }).check();
    expect(collected.apiRequests.length).toBe(before);
  });

  test("play advances the hour and pause stops it", async ({ page }) => {
    await planExample(page);
    const slider = page.getByRole("slider", { name: "Forecast hour" });
    await expect(slider).toBeEnabled();
    await page.getByRole("button", { name: /Play/ }).click();
    await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(0);
    await page.getByRole("button", { name: /Pause/ }).click();
    const stopped = await slider.inputValue();
    await page.waitForTimeout(1000);
    expect(await slider.inputValue()).toBe(stopped);
  });

  test("the load rule: 30,000 lb has no No Travel miles on the wind route, 30,001 has", async ({ page }) => {
    const windRoute = async () => {
      // The route with the most No Travel miles is the wind route in the recorded scenario.
      const all = await page.locator("article.card").evaluateAll((els) =>
        els.map((e) => Number.parseFloat(e.querySelector(".miles tbody td:last-child")?.textContent ?? "0")),
      );
      return Math.max(...all);
    };
    await open(page, CANONICAL_URL.replace("weight_lb=35000", "weight_lb=30000"));
    await expect(page.locator("#results-headline")).toBeVisible();
    expect(await windRoute()).toBe(0);
    await open(page, CANONICAL_URL.replace("weight_lb=35000", "weight_lb=30001"));
    await expect(page.locator("#results-headline")).toBeVisible();
    expect(await windRoute()).toBeGreaterThan(0);
    expect(page.url()).toContain("weight_lb=30001");
  });

  test("a failed heatmap keeps the routes; Retry loads it", async ({ page }) => {
    let failed = false;
    await page.route("**/api/heatmap?**", async (route) => {
      if (!failed) {
        failed = true;
        await route.fulfill({
          status: 502,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "upstream_error", message: "The weather service is not available right now. Please try again later.", service: "weather" } }),
        });
        return;
      }
      await route.continue();
    });
    await planExample(page);
    await expect(page.getByText("The weather corridor could not be loaded.")).toBeVisible();
    await expect(page.locator("article.card").first()).toBeVisible();
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("slider", { name: "Forecast hour" })).toBeEnabled();
  });

  test("an unrecorded place shows the fixture_missing message", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "Find routes" })).toBeVisible();
    await page.getByLabel("Origin").fill("Atlantis, ZZ");
    await page.getByLabel("Destination").fill("Salt Lake City, UT");
    await page.getByRole("button", { name: "Find routes" }).click();
    await expect(page.getByRole("alert")).toContainText("Demo mode only has recorded trips: Denver, CO → Salt Lake City, UT and Chicago, IL → Minneapolis, MN.");
  });

  test("mobile: no sideways scroll, banner above the map, dock below it, 44 px controls", async ({ page }, info) => {
    test.skip(info.project.name !== "mobile", "mobile only");
    await planExample(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    const banner = await page.locator(".banner").boundingBox();
    const map = await page.locator(".map").boundingBox();
    const dock = await page.locator(".dock-slot").boundingBox();
    expect(banner && map && banner.y < map.y).toBe(true);
    expect(map && dock && dock.y >= map.y + map.height - 1).toBe(true);
    for (const loc of [
      page.getByRole("button", { name: "Edit trip" }),
      page.getByRole("button", { name: "View checkpoints" }),
      page.getByRole("button", { name: "Show Route A on the map" }),
      page.getByRole("button", { name: /Play/ }),
    ]) {
      const box = await loc.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5);
    }
  });

  test("reduced motion: no transitions on cards and buttons", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await planExample(page);
    const durations = await page.evaluate(() =>
      ["article.card", "button.btn", "button.chip"].map((sel) => {
        const el = document.querySelector(sel);
        return el ? getComputedStyle(el).transitionDuration : "0s";
      }),
    );
    for (const d of durations) expect(d.split(",").every((x) => x.trim() === "0s")).toBe(true);
  });
});
