import { mkdirSync } from "node:fs";
import { expect, open, test } from "./helpers";

/**
 * Screenshots of the results screen in each language, at 1440 and 390 px, and a check that nothing overflows at 390.
 * Only runs with `I18N_SHOTS=<folder>` (it is for people to look at, not for CI):
 *   I18N_SHOTS=./shots/i18n npx playwright test e2e/i18n-shots.spec.ts --project=desktop
 */

const folder = process.env["I18N_SHOTS"];
const SIZES = [
  { name: "1440", width: 1440, height: 900 },
  { name: "390", width: 390, height: 844 },
];

for (const size of SIZES) {
  test.describe(`results at ${size.name} px`, () => {
    test.skip(!folder, "set I18N_SHOTS to take screenshots");
    test.use({ viewport: { width: size.width, height: size.height } });

    for (const lang of ["es", "en", "fr", "pt"]) {
      test(`${lang}`, async ({ page }) => {
        mkdirSync(folder as string, { recursive: true });
        await open(page, `lang=${lang}`);
        await page.getByRole("button", { name: /Denver → Salt Lake City/ }).click();
        await expect(page.locator("#results-headline")).toBeVisible();
        await page.locator("article.card details summary").first().click();
        await expect(page.locator(".cp-table").first()).toBeVisible();
        await page.waitForTimeout(900); // the route draws itself
        await page.screenshot({ path: `${folder}/results-${lang}-${size.name}.png`, fullPage: size.width < 900 });

        // Nothing is wider than the screen: not the page, not a card, not a button.
        const wide = await page.evaluate(() => {
          const limit = window.innerWidth + 1;
          const bad: string[] = [];
          for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
            if (el.closest(".table-scroll, .leaflet-container, .leaflet-control-container")) continue;
            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.right > limit && getComputedStyle(el).position !== "fixed") bad.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`);
          }
          return { scroll: document.documentElement.scrollWidth, limit, bad: bad.slice(0, 6) };
        });
        expect(wide.scroll, `page width in ${lang}: ${wide.bad.join(" | ")}`).toBeLessThanOrEqual(wide.limit);
        if (size.width < 900) expect(wide.bad, `elements wider than the screen in ${lang}`).toEqual([]); // the wide map has panes outside its box by design
        // Text that is cut off with an ellipsis, outside the places that are allowed to (title, place names).
        const clipped = await page.evaluate(() =>
          Array.from(document.querySelectorAll<HTMLElement>("button, .tag, .pill, .badge, th, .field__label, .banner__fact dt"))
            .filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== "visible")
            .map((el) => `${el.tagName.toLowerCase()}:${(el.textContent ?? "").trim().slice(0, 40)}`),
        );
        expect(clipped, `clipped text in ${lang}`).toEqual([]);
      });
    }
  });
}
