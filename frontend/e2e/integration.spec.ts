import { expect, open, test } from "./helpers";

/** Regressions found when the three tracks were put together. */

test("fleet board: the sticky header sits above the first row, never over it", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the table layout is desktop only (phones get cards)");
  await open(page, "view=fleet");
  await page.getByRole("button", { name: "Load sample fleet" }).first().click();
  const head = await page.locator(".fleet__table thead").boundingBox();
  const first = await page.locator(".fleet__table tbody tr").first().boundingBox();
  expect(head && first && first.y >= head.y + head.height - 1).toBe(true);
});
