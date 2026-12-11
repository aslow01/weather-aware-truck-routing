// Screenshots of every surface the road-and-weather detail added, at 1440 and 390 px, in English and Spanish.
// Needs the app served in fixture mode (see playwright.config.ts) and `SHOTS_URL` (default http://127.0.0.1:8770).
// Usage: node scripts/shots-realism.mjs "<output folder>"
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const base = process.env.SHOTS_URL ?? "http://127.0.0.1:8770";
const out = process.argv[2];
if (!out) throw new Error("Usage: node scripts/shots-realism.mjs <output folder>");
mkdirSync(out, { recursive: true });

const QUERY = "origin=Denver%2C%20CO&destination=Salt%20Lake%20City%2C%20UT&departure=2026-12-10T09:00&tz=America%2FDenver&weight_lb=35000&interval_mi=25";
const BLANK = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mPcv2L9fwAHXQLBmGZ0UQAAAABJRU5ErkJggg==", "base64");

const browser = await chromium.launch();
for (const lang of ["en", "es"]) {
  for (const [name, viewport] of [["1440", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: name === "390", isMobile: name === "390" });
    const page = await ctx.newPage();
    await page.route("**/tile.openstreetmap.org/**", (r) => r.fulfill({ status: 200, contentType: "image/png", body: BLANK }));
    const shot = (what) => page.screenshot({ path: join(out, `${name}-${lang}-${what}.png`) });
    await page.goto(`${base}/?lang=${lang}&${QUERY}`);
    await page.locator("#results-headline").waitFor();
    await page.waitForTimeout(1200);
    await shot("1-results");
    await page.screenshot({ path: join(out, `${name}-${lang}-2-results-full.png`), fullPage: true });
    // the checkpoint table of the selected route: weather line, night shading, passes
    const first = page.locator("article.card").first();
    await first.locator("summary").click();
    await first.locator(".cp-table").waitFor();
    await first.locator(".cp-table").scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await first.screenshot({ path: join(out, `${name}-${lang}-3-card-table.png`) });
    // the popup of a pass checkpoint
    const pass = first.locator("tr[data-pass] + tr .link-btn").first();
    if (await pass.count()) {
      await pass.click();
      await page.waitForTimeout(500);
      await shot("4-pass-popup");
      await page.keyboard.press("Escape");
    }
    // metric
    await page.goto(`${base}/?lang=${lang}&units=metric&${QUERY}`);
    await page.locator("#results-headline").waitFor();
    await page.waitForTimeout(800);
    await shot("5-metric");
    // the form with Leave now, and the departure shift links
    await page.getByRole("button", { name: /^(Edit trip|Editar viaje)/ }).click();
    await page.waitForTimeout(300);
    await page.locator("#trip-form-region").screenshot({ path: join(out, `${name}-${lang}-6-form.png`) });
    await ctx.close();
  }
}
await browser.close();
console.log("done", out);
