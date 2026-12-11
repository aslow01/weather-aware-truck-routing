import { DENVER_QUERY, expect, open, planExample, test } from "./helpers";

/** Fixes from the review round: the sample fleet, the driver view, keyboard traps and a link with a date that does not exist. */

const loadSample = async (page: import("@playwright/test").Page) => {
  await open(page, "view=fleet");
  const load = page.getByRole("button", { name: "Load sample fleet" });
  await expect(load).not.toHaveAttribute("aria-disabled", "true");
  await load.click();
  await expect(page.locator(".fleet__table tbody tr, .fleet__card")).toHaveCount(6);
};

test.describe("sample fleet", () => {
  test("never repeats a truck number: the plan added first keeps 101 and the sample takes the next ones", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await open(page, DENVER_QUERY);
    await expect(page.locator("#results-headline")).toBeVisible();
    await page.getByRole("link", { name: "Fleet board" }).click();
    await page.getByRole("button", { name: "Add current plan" }).click();
    await expect(page.locator(".fleet__table tbody tr")).toHaveCount(1);
    await page.getByRole("button", { name: "Load sample fleet" }).click();
    await expect(page.locator(".fleet__table tbody tr")).toHaveCount(7);
    const trucks = await page.locator(".fleet__table tbody th").allTextContents();
    expect(new Set(trucks).size).toBe(7);
    expect(trucks.sort()).toEqual(["101", "102", "103", "104", "105", "106", "107"]);
    // loading it again replaces the sample instead of doubling it
    await page.getByRole("button", { name: "Load sample fleet" }).click();
    await expect(page.locator(".fleet__table tbody tr")).toHaveCount(7);
  });

  test("shows a watched trip with a labelled change, says which rows run on the demo storm, and says it is a sample once", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await loadSample(page);
    await expect(page.locator(".demo-pill", { hasText: "Sample fleet loaded" })).toHaveCount(1);
    const changed = page.locator(".fleet__changed");
    await expect(changed).toHaveCount(1);
    await expect(changed).toContainText("Sample change");
    await expect(page.locator(".fleet__summary")).toContainText("Changed1");
    expect(await page.locator(".fleet__table .pill--demo").count()).toBeGreaterThanOrEqual(3);
    await expect(page.locator(".fleet__table .pill", { hasText: /^Sample$/ })).toHaveCount(0);
    // the hint is the disabled button's tooltip and its description, not a line under the subtitle
    await expect(page.locator(".fleet__hint")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add current plan" })).toHaveAttribute("title", "Plan a trip first.");
    await expect(page.locator(".fleet__table thead")).toContainText("Severe+ mi");
    await expect(page.locator(".fleet__table thead")).toContainText("Cost");
    // the change opens in the alerts panel and says it was made up
    await changed.click();
    const panel = page.getByRole("dialog", { name: "Forecast changes" });
    await expect(panel).toContainText("Sample change");
    await expect(panel).toContainText("Low");
    await expect(panel).toContainText("Severe");
    await page.keyboard.press("Escape");
    // a refresh does not undo it
    await page.getByRole("button", { name: "Refresh all" }).click();
    await expect(page.getByRole("button", { name: "Refresh all" })).toBeVisible();
    await expect(page.locator(".fleet__changed")).toHaveCount(1);
    // the same road at another hour, in one line
    await expect(page.locator(".fleet__insight")).toContainText("Same road, different hour.");
  });

  test("the Driver view link opens the trip of the plan on screen, or lets you pick one", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await loadSample(page);
    await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Driver view" }).click();
    await expect(page.getByRole("heading", { name: "No trip selected" })).toBeVisible();
    const picks = page.locator(".driver__pick-btn");
    await expect(picks).toHaveCount(6);
    await picks.first().click();
    await expect(page.locator(".driver__truck")).toContainText("Truck 101");
    // the app's clock (the recorded day at 8:00 MST), not the browser's: the trip has not left yet
    await expect(page.locator(".driver__status")).toContainText(/Departs in/);
    // going away and coming back opens the same trip
    await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Fleet board" }).click();
    await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Driver view" }).click();
    await expect(page.locator(".driver__truck")).toContainText("Truck 101");
  });
});

test.describe("keyboard", () => {
  test("Shift+Tab from the top of the History drawer never lands on the page behind it", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await planExample(page);
    await page.getByRole("button", { name: /^History/ }).click();
    const drawer = page.getByRole("dialog", { name: "History" });
    await expect(drawer.getByRole("heading", { name: "History" })).toBeFocused();
    // a native modal: focus is in the dialog or leaves to the browser's own UI (the body), never to the inert page
    const where = () => page.evaluate(() => (document.activeElement?.closest("dialog") ? "dialog" : document.activeElement?.tagName === "BODY" ? "browser" : "page"));
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Shift+Tab");
      expect(await where()).not.toBe("page");
    }
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab");
      expect(await where()).not.toBe("page");
    }
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /^History/ })).toBeFocused();
  });

  test("Shift+Tab from the first Export item closes the menu and the focus stays on the page", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await planExample(page);
    const trigger = page.getByRole("button", { name: "Export", exact: true });
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByRole("menu")).toBeHidden();
    const active = await page.evaluate(() => document.activeElement?.tagName ?? "");
    expect(active).not.toBe("BODY");
  });
});

test.describe("a link with a date that does not exist", () => {
  test("leaves the field empty with its error, and the console clean (no browser warning either)", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    const warnings: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "warning") warnings.push(m.text());
    });
    await open(page, "origin=Denver%2C%20CO&destination=Salt%20Lake%20City%2C%20UT&departure=2026-02-30T09:00&tz=America%2FDenver&weight_lb=35000&interval_mi=25");
    await expect(page.locator(".field__error").first()).toBeVisible();
    await expect(page.locator("input[name=departure]")).toHaveValue("");
    expect(warnings).toEqual([]);
  });
});
