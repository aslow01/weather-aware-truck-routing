import { expect, test as base, type Page } from "@playwright/test";

/**
 * Risk explanation ("Why this level?", "Why this score?"), trip cost, export menu, print.
 * Same harness as plan.spec.ts: every test fails on a console error, a page error or a CSP violation.
 */

const TILE_HOST = "tile.openstreetmap.org";
const APP_HOST = process.env["E2E_HOST"] ?? "127.0.0.1:8765";
const BLANK_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mPcv2L9fwAHXQLBmGZ0UQAAAABJRU5ErkJggg==",
  "base64",
);

const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ page }, use) => {
    const problems: string[] = [];
    const hosts = new Set<string>();
    page.on("console", (m) => {
      if (m.type() === "error" && !/^Failed to load resource: the server responded with a status of [45]\d\d/.test(m.text())) {
        problems.push(`console.error: ${m.text()}`);
      }
    });
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    page.on("request", (r) => {
      const host = new URL(r.url()).host;
      if (host) hosts.add(host); // blob: downloads have no host
    });
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (e) => {
        console.error(`securitypolicyviolation: ${e.violatedDirective} ${e.blockedURI}`);
      });
    });
    await page.route(`**/${TILE_HOST}/**`, (r) => r.fulfill({ status: 200, contentType: "image/png", body: BLANK_PNG }));
    await use(problems);
    expect(problems, "console errors, page errors or CSP violations").toEqual([]);
    for (const h of hosts) expect([APP_HOST, TILE_HOST]).toContain(h);
    },
    { auto: true },
  ],
});

async function planExample(page: Page, query = ""): Promise<void> {
  await page.goto(`/${query ? `?${query}` : ""}`);
  await expect(page.getByRole("button", { name: /Denver → Salt Lake City/ })).toBeEnabled();
  await page.getByRole("button", { name: /Denver → Salt Lake City/ }).click();
  await expect(page.locator("#results-headline")).toBeVisible();
}

const recommendedCard = (page: Page) => page.locator("article.card", { has: page.locator(".tag--recommended") });

test.describe("Why this level?", () => {
  test("the popup explains the deciding variable and the Level column names it", async ({ page }) => {
    await planExample(page);
    const card = recommendedCard(page);
    await card.getByText(/^Checkpoints \(/).click();
    await expect(card.locator(".lvl__why").first()).toBeVisible();
    const row = card.locator('tr:not([data-level="low"]) .link-btn').first();
    await row.click();
    const popup = page.locator(".cp-popup");
    await expect(popup).toBeVisible();
    await expect(popup.locator(".cp-popup__why-title")).toHaveText("Why this level?");
    await expect(popup.locator(".cp-popup__why-line").first()).toContainText(/decided it|by the wind table|both reach/);
    await expect(popup.locator(".why-ruler").first()).toBeAttached();
    await expect(popup.locator(".why-ruler__band.is-current")).toHaveCount(await popup.locator(".why-ruler").count());
    await expect(popup).toContainText("The level is the worst of wind, rain and snow.");
  });

  test("a Low checkpoint says all three variables are under the first threshold, with no ruler", async ({ page }) => {
    await planExample(page);
    const card = recommendedCard(page);
    await card.getByText(/^Checkpoints \(/).click();
    await card.locator('tr[data-level="low"] .link-btn').first().click();
    const popup = page.locator(".cp-popup");
    await expect(popup).toContainText("All three are under the first threshold");
    await expect(popup.locator(".why-ruler")).toHaveCount(0);
  });
});

test.describe("Why this score?", () => {
  test("the table adds up to the average risk shown on the card", async ({ page }) => {
    await planExample(page);
    const card = recommendedCard(page);
    const toggle = card.getByRole("button", { name: "Why this score?" });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const avg = /Average risk (\d\.\d\d)/.exec((await card.locator(".card__avg").textContent()) ?? "")?.[1];
    expect(avg).toBeTruthy();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const panel = card.locator(".score-why");
    await expect(panel).toBeVisible();
    await expect(panel.locator("tbody tr")).toHaveCount(5);
    await expect(panel.locator(".score-why__formula")).toContainText(`= ${avg}.`);
    await expect(panel.locator(".comp-bar")).toHaveAttribute("aria-label", /Low .* mi/);
  });
});

test.describe("trip cost", () => {
  test("opens, recalculates from the inputs, keeps the ranking, goes to the URL and resets", async ({ page }) => {
    await planExample(page);
    const order = async () => page.locator("article.card .card__title").allTextContents();
    const before = await order();
    await expect(recommendedCard(page).locator(".card__cost")).toContainText(/Est\. cost \$\d/);
    await page.getByRole("button", { name: "Trip cost", exact: true }).click();
    const panel = page.locator(".cost-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByLabel("Diesel price")).toHaveValue("3.75");
    await expect(panel.getByLabel("Fuel economy")).toHaveValue("6.5");
    await expect(panel.getByLabel("Driver pay")).toHaveValue("32");
    await expect(panel.getByLabel("Late-delivery penalty")).toHaveValue("65");
    const total = () => panel.locator("tbody tr").first().locator("td").last().innerText();
    const t0 = await total();

    await panel.getByLabel("Fuel economy").fill("13");
    await expect.poll(total).not.toBe(t0);
    await expect.poll(() => page.url()).toContain("mpg=13");
    expect(await order()).toEqual(before); // cost is shown, never ranked

    const t1 = await total();
    await panel.getByLabel("Fuel economy").fill("99"); // invalid: error, last valid totals stay
    await expect(panel.getByText("Enter between 3 and 15 mpg.")).toBeVisible();
    await expect(panel.getByLabel("Fuel economy")).toHaveAttribute("aria-invalid", "true");
    await page.waitForTimeout(450);
    expect(await total()).toBe(t1);

    await panel.getByRole("button", { name: "Reset" }).click();
    await expect(panel.getByLabel("Fuel economy")).toHaveValue("6.5");
    await expect.poll(total).toBe(t0);
    expect(page.url()).not.toContain("mpg=");
    await expect(panel.getByRole("status")).toHaveText("Cost assumptions reset.");
    await panel.getByRole("button", { name: "Close trip cost" }).click();
    await expect(panel).toBeHidden();
  });

  test("assumptions in the address are restored on load", async ({ page }) => {
    await planExample(page, "fuel=4.5&pay=40");
    await page.getByRole("button", { name: "Trip cost", exact: true }).click();
    await expect(page.getByLabel("Diesel price")).toHaveValue("4.5");
    await expect(page.getByLabel("Driver pay")).toHaveValue("40");
    await expect(page.getByLabel("Fuel economy")).toHaveValue("6.5");
  });

  test("no horizontal scroll at the current width with the panel and an explanation open", async ({ page }) => {
    await planExample(page);
    await page.getByRole("button", { name: "Trip cost", exact: true }).click();
    await recommendedCard(page).getByRole("button", { name: "Why this score?" }).click();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe("export", () => {
  test("keyboard: Enter opens on the first item, arrows move, Esc closes and returns to the button", async ({ page }) => {
    await planExample(page);
    const trigger = page.getByRole("button", { name: "Export", exact: true });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const items = page.getByRole("menuitem");
    await expect(items).toHaveCount(4);
    await expect(items.nth(0)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press("End");
    await expect(items.nth(3)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(items.nth(0)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.press("ArrowUp");
    await expect(items.nth(3)).toBeFocused();
    await page.mouse.click(5, 5); // outside: closes
    await expect(page.getByRole("menu")).toBeHidden();
  });

  test("CSV: named after the trip, one row per checkpoint, no cell starts a formula", async ({ page }) => {
    await planExample(page);
    await page.getByRole("button", { name: "Export", exact: true }).click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Download checkpoints (CSV)" }).click()]);
    expect(download.suggestedFilename()).toMatch(/^route-plan_denver-co_salt-lake-city-ut_\d{4}-\d{2}-\d{2}\.csv$/);
    const path = await download.path();
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(path, "utf8").replace(/^﻿/, "");
    const lines = text.split("\r\n").filter(Boolean);
    expect(lines[0]).toMatch(/^route,recommended,rank,checkpoint,mile,/);
    const total = (await page.locator("article.card").evaluateAll((els) => els.map((e) => Number(/Checkpoints \((\d+)\)/.exec(e.textContent ?? "")?.[1] ?? 0)))).reduce((a, b) => a + b, 0);
    expect(lines.length - 1).toBe(total);
    for (const l of lines.slice(1)) expect(l).not.toMatch(/(^|,)[=@]/);
    await expect(page.getByRole("status").filter({ hasText: "Checkpoints downloaded." })).toHaveCount(1);
  });

  test("JSON: the plan, the cost assumptions and the link", async ({ page }) => {
    await planExample(page, "mpg=7");
    await page.getByRole("button", { name: "Export", exact: true }).click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Download plan (JSON)" }).click()]);
    expect(download.suggestedFilename()).toMatch(/\.json$/);
    const { readFileSync } = await import("node:fs");
    const body = JSON.parse(readFileSync(await download.path(), "utf8")) as { format: string; plan: { routes: unknown[] }; cost: { assumptions: { mpg: number } }; share_link: string };
    expect(body.format).toBe("weather-truck-routing-plan");
    expect(body.plan.routes.length).toBeGreaterThanOrEqual(2);
    expect(body.cost.assumptions.mpg).toBe(7);
    expect(body.share_link).toContain("origin=");
  });

  test("copy share link puts the current address on the clipboard", async ({ page, context }, info) => {
    test.skip(info.project.name !== "desktop", "clipboard permissions: desktop only");
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await planExample(page, "pay=40");
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByRole("menuitem", { name: "Copy share link" }).click();
    await expect(page.getByRole("menuitem", { name: "Link copied" })).toBeVisible();
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toBe(page.url());
    expect(clip).toContain("pay=40");
  });
});

test.describe("print", () => {
  test("the sheet exists only while printing, hides the app, and fits two Letter pages", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only (PDF rendering)");
    await planExample(page);
    await expect(page.locator(".print-sheet")).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
    await page.emulateMedia({ media: "print" });
    const sheet = page.locator(".print-sheet");
    await expect(sheet).toBeVisible();
    await expect(page.locator(".app")).toBeHidden();
    await expect(sheet).toContainText("Route B is recommended");
    await expect(sheet.locator(".print-checkpoints tbody tr").first()).toBeVisible();
    await expect(sheet).toContainText("Open this plan:");
    const pdf = await page.pdf({ format: "Letter" });
    const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    expect(pages).toBeLessThanOrEqual(2);
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    await page.emulateMedia({ media: "screen" });
    await expect(page.locator(".print-sheet")).toHaveCount(0);
    await expect(page.locator(".app")).toBeVisible();
  });
});
