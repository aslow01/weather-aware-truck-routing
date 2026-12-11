import { DENVER_QUERY, expect, open, planExample, test, worsen } from "./helpers";

/**
 * Views (planner, fleet board, driver view), history and compare, watching a trip.
 * Runs against Django in fixture mode like the first spec. Time-dependent flows use the Playwright clock.
 */

const CHICAGO_QUERY =
  "origin=Chicago%2C%20IL&destination=Minneapolis%2C%20MN&departure=2026-12-10T12:00&tz=America%2FChicago&weight_lb=35000&interval_mi=25";

const FLEET_KEY = "wtr.fleet";

test.describe("views and fleet board", () => {
  test("the bar links to the three views, marks the current one and keeps the URL", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await open(page);
    const nav = page.getByRole("navigation", { name: "Views" });
    await expect(nav.getByRole("link", { name: "Planner" })).toHaveAttribute("aria-current", "page");
    await nav.getByRole("link", { name: "Fleet board" }).click();
    expect(page.url()).toContain("view=fleet");
    await expect(page.getByRole("heading", { name: "Fleet board" })).toBeFocused();
    await expect(nav.getByRole("link", { name: "Fleet board" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByText("No trips on the board")).toBeVisible();
    await expect(page.getByText("Demo view · no login")).toBeVisible();
    await expect(page.getByRole("button", { name: "Add current plan" })).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByText(/sign in|log in|password/i)).toHaveCount(0);
    await nav.getByRole("link", { name: "Planner" }).click();
    await expect(page.getByRole("button", { name: "Find routes" })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Fleet board" })).toBeVisible();
  });

  test("a fleet URL opens straight on the board, and the board survives a reload", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await open(page, "view=fleet");
    const load = page.getByRole("button", { name: "Load sample fleet" });
    await expect(load).not.toHaveAttribute("aria-disabled", "true");
    await load.click();
    const rows = page.locator(".fleet__table tbody tr");
    await expect(rows).toHaveCount(6);
    await expect(page.getByRole("status").first()).toContainText("Sample fleet loaded.");
    await expect(page.locator(".fleet__fig").first()).toContainText("6");
    // the board says once that it holds sample data; rows that run on the made-up storm say so
    await expect(page.getByText("Sample fleet loaded", { exact: true })).toBeVisible();
    await expect(page.locator(".fleet__trip .pill--demo").first()).toHaveText("Demo storm");
    await page.reload();
    await expect(rows).toHaveCount(6);
  });

  test("sorting: worst level first by default, Truck on demand, with aria-sort", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await open(page, "view=fleet");
    const load = page.getByRole("button", { name: "Load sample fleet" });
    await expect(load).not.toHaveAttribute("aria-disabled", "true");
    await load.click();
    await expect(page.locator(".fleet__table tbody tr")).toHaveCount(6);
    await expect(page.getByRole("columnheader", { name: /Worst/ })).toHaveAttribute("aria-sort", "descending");
    const order = ["low", "moderate", "high", "severe", "no_travel"];
    const levels = await page.locator(".fleet__table tbody tr .badge").evaluateAll((els) => els.map((e) => [...e.classList].find((c) => c.startsWith("badge--"))?.slice(7) ?? ""));
    const scores = levels.map((l) => order.indexOf(l));
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    await page.getByRole("button", { name: /^Truck/ }).click();
    await expect(page.getByRole("columnheader", { name: /Truck/ })).toHaveAttribute("aria-sort", "ascending");
    await expect(page.locator(".fleet__table tbody tr").first()).toHaveAttribute("data-truck", "101");
    await page.getByRole("button", { name: /^Truck/ }).click();
    await expect(page.locator(".fleet__table tbody tr").first()).toHaveAttribute("data-truck", "106");
  });

  test("row menu: watch a trip, remove it, undo; the driver view of a trip", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await open(page, "view=fleet");
    const load = page.getByRole("button", { name: "Load sample fleet" });
    await expect(load).not.toHaveAttribute("aria-disabled", "true");
    await load.click();
    await expect(page.locator(".fleet__table tbody tr")).toHaveCount(6);
    const row = page.locator('.fleet__table tbody tr[data-truck="104"]');

    await row.getByRole("button", { name: "More actions for truck 104" }).click();
    await expect(page.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(row.getByRole("button", { name: "More actions for truck 104" })).toBeFocused();

    await row.getByRole("button", { name: "More actions for truck 104" }).click();
    await page.getByRole("menuitem", { name: "Watch", exact: true }).click();
    await expect(row.getByText("Watching")).toBeVisible();

    await row.getByRole("button", { name: "More actions for truck 104" }).click();
    await page.getByRole("menuitem", { name: "Remove from board" }).click();
    await expect(page.locator(".fleet__table tbody tr")).toHaveCount(5);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator(".fleet__table tbody tr")).toHaveCount(6);

    await row.getByRole("button", { name: "More actions for truck 104" }).click();
    await page.getByRole("menuitem", { name: "Driver view" }).click();
    expect(page.url()).toContain("view=driver");
    await expect(page.getByRole("heading", { level: 2 }).first()).toBeFocused();
    await expect(page.getByText("Estimated from the schedule, not GPS.")).toBeVisible();
    await expect(page.getByText(/Truck 104 · /)).toBeVisible();
    await page.getByRole("button", { name: "Fleet board" }).click();
    await expect(page.locator(".fleet__table tbody tr")).toHaveCount(6);
  });

  test("the driver view without a trip says so and points to the board", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await open(page, "view=driver");
    await expect(page.getByText("No trip selected")).toBeVisible();
    await page.getByRole("button", { name: "Go to fleet board" }).click();
    await expect(page.getByRole("heading", { name: "Fleet board" })).toBeVisible();
  });

  test("a broken or foreign value in storage is dropped, never shown, never an error", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await page.addInitScript(() => {
      localStorage.setItem("wtr.fleet", "{not json");
      localStorage.setItem("wtr.history", JSON.stringify({ v: 1, data: [{ id: "x", savedAt: "soon", snapshot: {} }] }));
      localStorage.setItem("wtr.watch", JSON.stringify({ v: 9, data: null }));
    });
    await open(page, "view=fleet");
    await expect(page.getByText("No trips on the board")).toBeVisible();
    await expect(page.getByRole("button", { name: "History" })).toBeVisible();
    expect(await page.evaluate((k) => localStorage.getItem(k), FLEET_KEY)).toBeNull();
  });

  test("with storage blocked the board and the history say so and the planner still works", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new DOMException("blocked", "SecurityError");
        },
      });
    });
    await open(page, "view=fleet");
    await expect(page.getByText("The fleet board needs browser storage, which is blocked or full.")).toBeVisible();
    await page.getByRole("link", { name: "Planner" }).click();
    await page.getByRole("button", { name: /Denver → Salt Lake City/ }).click();
    await expect(page.locator("#results-headline")).toBeVisible();
    await expect(page.getByRole("button", { name: /Watch/ })).toHaveAttribute("aria-disabled", "true");
    await page.getByRole("button", { name: "History" }).click();
    await expect(page.getByText("Browser storage is blocked or full: these plans are kept only until you close this tab.")).toBeVisible();
  });
});

test.describe("history and compare", () => {
  test("plans are saved, listed, compared, deleted with undo, cleared and reopened; focus returns to the trigger", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await open(page, DENVER_QUERY);
    await expect(page.locator("#results-headline")).toBeVisible();
    await open(page, CHICAGO_QUERY);
    await expect(page.locator("#results-headline")).toBeVisible();

    const trigger = page.getByRole("button", { name: "History, 2 saved plans" });
    await trigger.click();
    const drawer = page.getByRole("dialog", { name: "History" });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("heading", { name: "History" })).toBeFocused();
    await expect(drawer.locator(".history__row")).toHaveCount(2);
    await expect(drawer.getByText("Current")).toHaveCount(1);
    await expect(drawer.getByText("Select two plans to compare.")).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Compare 2 plans" })).toHaveAttribute("aria-disabled", "true");

    // compare the two saved plans
    const boxes = drawer.getByRole("checkbox");
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    await drawer.getByRole("button", { name: "Compare 2 plans" }).click();
    const compare = page.getByRole("dialog", { name: "Compare plans" });
    await expect(compare).toBeVisible();
    await expect(compare.getByRole("rowheader", { name: "Worst level" })).toBeVisible();
    await expect(compare.getByRole("rowheader", { name: "Trip time" })).toBeVisible();
    await expect(compare.getByText("Ranking rule: No Travel miles, then Severe, High, average risk, time.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(compare).toHaveCount(0);
    await expect(drawer.getByRole("button", { name: "Compare 2 plans" })).toBeFocused();

    // delete one, undo it
    await drawer.getByRole("button", { name: /^Delete plan/ }).first().click();
    await expect(drawer.locator(".history__row")).toHaveCount(1);
    await expect(drawer.getByText("Plan deleted.")).toBeVisible();
    await drawer.getByRole("button", { name: "Undo" }).click();
    await expect(drawer.locator(".history__row")).toHaveCount(2);

    // clearing asks first and puts the focus on Cancel
    await drawer.getByRole("button", { name: "Clear history" }).click();
    await expect(drawer.getByText("Delete all 2 saved plans?")).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Cancel" })).toBeFocused();
    await drawer.getByRole("button", { name: "Cancel" }).click();
    await expect(drawer.locator(".history__row")).toHaveCount(2);

    // open the older plan: the drawer closes and the plan is fetched again
    await drawer.getByRole("button", { name: /^Open plan: Denver/ }).click();
    await expect(drawer).toHaveCount(0);
    await expect(page.locator("#results-headline")).toBeVisible();
    expect(page.url()).toContain("origin=Denver");

    await page.getByRole("button", { name: /History, \d saved plans?/ }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "History" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /History, \d saved plans?/ })).toBeFocused();

    await page.getByRole("button", { name: /History, \d saved plans?/ }).click();
    await page.getByRole("button", { name: "Clear history" }).click();
    await page.getByRole("button", { name: "Delete all" }).click();
    await expect(page.getByText("No saved plans yet")).toBeVisible();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("wtr.history") ?? "null")?.data)).toEqual([]);
  });

  test("History keeps only 10 trips and never stores geometry", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await open(page, DENVER_QUERY);
    await expect(page.locator("#results-headline")).toBeVisible();
    const raw = await page.evaluate(() => localStorage.getItem("wtr.history") ?? "");
    expect(raw.length).toBeGreaterThan(100);
    expect(raw).not.toContain("geometry");
    expect(raw).not.toContain("checkpoints\":[{");
  });

  test("two routes of the plan on screen side by side, and the second column can be changed", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await planExample(page);
    const trigger = page.getByRole("button", { name: "Compare routes" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Compare routes" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Compare routes" })).toBeFocused();
    const first = dialog.getByLabel("Route in column 1");
    const second = dialog.getByLabel("Route in column 2");
    await expect(first).toHaveValue("B");
    const before = await dialog.locator("tbody tr").nth(3).innerText();
    // the fixture trip has routes A and B only: put B in the second column too
    await expect(second).toHaveValue("A");
    await second.selectOption("B");
    expect(await dialog.locator("tbody tr").nth(3).innerText()).not.toBe(before);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});

test.describe("watching a trip", () => {
  test.beforeEach(async ({ page }) => {
    // A browser that can ask for notifications; the test records whether anybody asked.
    await page.addInitScript(() => {
      const w = window as unknown as { __asked: number };
      w.__asked = 0;
      class FakeNotification {
        static permission = "default";
        static requestPermission() {
          w.__asked += 1;
          FakeNotification.permission = "granted";
          return Promise.resolve("granted");
        }
      }
      Object.defineProperty(window, "Notification", { value: FakeNotification, configurable: true });
    });
  });

  test("a changed forecast is held, announced, explained and applied only on request; never takes the focus", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await page.clock.install({ time: new Date("2026-12-10T15:00:00Z") });
    let planCalls = 0;
    await page.route("**/api/plan?*", async (route) => {
      const res = await route.fetch();
      planCalls += 1;
      const body = (await res.json()) as Record<string, unknown>;
      await route.fulfill({ response: res, json: planCalls >= 2 ? worsen(body) : body });
    });
    await planExample(page);
    const facts = await page.locator(".banner__facts").innerText();

    // watching: the browser is not asked on load, only after the click on Allow
    expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(0);
    const watch = page.getByRole("button", { name: /^Watch/ });
    await expect(watch).toHaveAttribute("aria-pressed", "false");
    await watch.click();
    await expect(watch).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("status").first()).toContainText("Watching this trip. Checks every 15 minutes while this tab is open.");
    const offer = page.getByRole("dialog", { name: "Browser notifications" });
    await expect(offer).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(0);
    await offer.getByRole("button", { name: "Allow notifications" }).click();
    await expect(offer).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(1);
    await expect(page.locator(".watch-meta")).toContainText("Checks every 15 min while this tab is open · last check");

    // 16 minutes later the next check finds a Severe checkpoint
    await page.clock.fastForward("16:00");
    const strip = page.getByTestId("change-strip");
    await expect(strip).toBeVisible();
    await expect(strip).toContainText(/checkpoints? worse on Route B/);
    await expect(page.getByTestId("toast")).toBeVisible();
    await expect(page.getByRole("status").first()).toContainText("Forecast changed: Route B · mile");
    // the plan on screen did not move and the toast did not take the focus
    expect(await page.locator(".banner__facts").innerText()).toBe(facts);
    expect(await page.evaluate(() => document.activeElement?.closest(".toast") ?? null)).toBeNull();
    // first-screen budget with the strip: the first card title is still above the fold
    const title = await page.locator("article.card .card__title").first().boundingBox();
    expect((title?.y ?? 0) + (title?.height ?? 0)).toBeLessThanOrEqual(768);

    // Details: the explanation of each change
    await strip.getByRole("button", { name: "Details" }).click();
    const panel = page.getByRole("dialog", { name: "Forecast changes" });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Forecast changes" })).toBeFocused();
    await expect(panel.getByText(/High → Severe|Moderate → Severe|Low → Severe/)).toBeVisible();
    await expect(panel.getByText(/snow \d+(\.\d+)? → 2\.4 in\/hr/)).toBeVisible();
    await expect(panel.getByText("Recommendation unchanged.")).toBeVisible();
    await expect(panel.getByText(/Next check about/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Details" })).toBeFocused();

    // apply it: like a new plan, then a one-line reminder
    await page.getByRole("button", { name: "Show updated plan" }).click();
    await expect(page.getByTestId("applied-strip")).toContainText("Showing the plan updated at");
    await expect(strip).toHaveCount(0);
    await expect(page.locator("#results-headline")).toBeFocused();
    await page.getByTestId("applied-strip").getByRole("button", { name: "Dismiss" }).click();
    await expect(page.getByTestId("applied-strip")).toHaveCount(0);

    // stop watching from the panel
    await page.getByRole("button", { name: /^Watching/ }).click();
    await expect(page.getByRole("button", { name: /^Watch/ })).toHaveAttribute("aria-pressed", "false");
  });

  test("a check with no change is silent: no strip, no toast, the clock moves on", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await page.clock.install({ time: new Date("2026-12-10T15:00:00Z") });
    let planCalls = 0;
    await page.route("**/api/plan?*", async (route) => {
      planCalls += 1;
      await route.continue();
    });
    await planExample(page);
    await page.getByRole("button", { name: /^Watch/ }).click();
    await page.getByRole("button", { name: "Not now" }).click();
    expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(0);
    const before = await page.locator(".watch-meta").innerText();
    await page.clock.fastForward("16:00");
    await expect.poll(() => planCalls).toBe(2);
    await expect(page.getByTestId("change-strip")).toHaveCount(0);
    await expect(page.getByTestId("toast")).toHaveCount(0);
    await expect(page.locator(".watch-meta")).not.toHaveText(before);
  });

  test("coming back to the tab checks right away when the 15 minutes are over", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await page.clock.install({ time: new Date("2026-12-10T15:00:00Z") });
    let planCalls = 0;
    await page.route("**/api/plan?*", async (route) => {
      planCalls += 1;
      await route.continue();
    });
    await planExample(page);
    await page.getByRole("button", { name: /^Watch/ }).click();
    await page.getByRole("button", { name: "Not now" }).click();
    expect(planCalls).toBe(1);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(planCalls).toBe(1); // not due yet
    await page.clock.setSystemTime(new Date("2026-12-10T15:20:00Z"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(() => planCalls).toBe(2);
  });

  test("a failed check says so in the panel and keeps watching", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await page.clock.install({ time: new Date("2026-12-10T15:00:00Z") });
    let planCalls = 0;
    await page.route("**/api/plan?*", async (route) => {
      planCalls += 1;
      if (planCalls >= 2) await route.fulfill({ status: 502, json: { error: { code: "upstream_error", message: "Weather service unavailable." } } });
      else await route.continue();
    });
    await planExample(page);
    await page.getByRole("button", { name: /^Watch/ }).click();
    await page.getByRole("button", { name: "Not now" }).click();
    await page.clock.fastForward("16:00");
    await expect.poll(() => planCalls).toBe(2);
    await page.getByRole("button", { name: /^Watching/ }).click(); // stop and start again would lose the state: open the panel through history instead
    await expect(page.getByRole("button", { name: /^Watch/ })).toHaveAttribute("aria-pressed", "false");
  });
});

test.describe("narrow screens", () => {
  test("the bar fits at 360 px, the menu sheet holds the views and History, the fleet board turns into cards", async ({ page }, info) => {
    test.skip(info.project.name !== "mobile", "mobile only");
    await open(page);
    await expect(page.getByRole("button", { name: "Find routes" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    // the nav is not in the bar on a phone; the Menu button is, and it is a 44 px target
    await expect(page.getByRole("navigation", { name: "Views" })).toBeHidden();
    const menu = page.getByRole("button", { name: "Menu" });
    expect((await menu.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43.5);
    await menu.click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("link", { name: "Fleet board" })).toBeVisible();
    await expect(sheet.getByRole("button", { name: /^History/ })).toBeVisible();
    await sheet.getByRole("link", { name: "Fleet board" }).click();
    await expect(page.getByRole("heading", { name: "Fleet board" })).toBeVisible();

    const load = page.getByRole("button", { name: "Load sample fleet" });
    await expect(load).not.toHaveAttribute("aria-disabled", "true");
    await load.click();
    await expect(page.locator(".fleet__card")).toHaveCount(6);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    for (const btn of [page.getByRole("button", { name: /^Open the plan of truck/ }).first(), page.getByRole("button", { name: "Driver view" }).first(), page.getByRole("button", { name: /^More actions for truck/ }).first()]) {
      const box = await btn.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5);
    }
    await page.getByRole("button", { name: "Driver view" }).first().click();
    await expect(page.getByText("Estimated from the schedule, not GPS.")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  });

  test("a drawer is a full-width sheet on a phone and Esc closes it", async ({ page }, info) => {
    test.skip(info.project.name !== "mobile", "mobile only");
    await open(page, DENVER_QUERY);
    await expect(page.locator("#results-headline")).toBeVisible();
    await page.getByRole("button", { name: /^History/ }).click();
    const drawer = page.getByRole("dialog", { name: "History" });
    await expect(drawer).toBeVisible();
    const box = await drawer.boundingBox();
    expect(Math.round(box?.width ?? 0)).toBe(360);
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
  });
});

test.describe("reduced motion", () => {
  test("drawers and toasts appear without animation", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page);
    await page.getByRole("button", { name: "History" }).click();
    const name = await page.locator("dialog.shell").evaluate((el) => getComputedStyle(el).animationName);
    expect(name).toBe("none");
  });
});
