import { expect, open, planExample, test, DENVER_QUERY } from "./helpers";

/**
 * The road and weather detail: advisories and NWS chips, pass checkpoints, weather line, forecast age, closures footer,
 * Leave now, other places with the same name, units, loading stages, and one smoke per language.
 * Fixture mode: the clock is frozen at the recorded day (Thu Dec 10 2026, 15:00 UTC = 8:00 MST).
 */

const desktopOnly = (info: { project: { name: string } }) => test.skip(info.project.name !== "desktop", "desktop only");

test.describe("advisories", () => {
  test("an NWS alert is a chip with the official name, its miles and when it ends; ice and gusts sit beside it", async ({ page }) => {
    await planExample(page);
    const chips = page.locator(".cstrip .adv-chip");
    // Fixture mode is a made-up storm: its alerts say Demo, never NWS.
    await expect(chips.first()).toContainText("Demo Winter Storm Warning");
    await expect(chips.first()).toContainText(/mile \d+–\d+/);
    await expect(chips.first()).toContainText(/until .*(AM|PM) MST/);
    // the first card lists them too (four at most, the rest counted)
    await expect(page.locator("article.card").first().locator(".adv-chips")).toBeVisible();
    // route A (the other card) has a gusts advisory worded by trailer weight in its screen-reader text
    const gust = page.locator("article.card[data-route-id='A'] .adv-chip--gusts");
    await expect(gust).toContainText(/Gusts \d+\smph/);
    await expect(gust.locator(".sr-only")).toContainText(/crosswinds|light or empty/);
  });

  test("a real alert says NWS, and the demo storm's alerts never do", async ({ page }) => {
    await page.route("**/api/plan?*", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      for (const r of body.routes) for (const a of r.nws_alerts) a.sender = "NWS Cheyenne WY";
      await route.fulfill({ response: res, json: body });
    });
    await planExample(page);
    await expect(page.locator(".cstrip .adv-chip").first()).toContainText("NWS Winter Storm Warning");
  });

  test("snow on a pass, visibility under a mile and a US highway are chips, and never change a level", async ({ page }) => {
    await planExample(page);
    const card = page.locator("article.card[data-route-id='B']");
    await expect(card.locator(".adv-chip--snow").first()).toContainText(/Snow at .* · mile \d+–\d+/);
    await card.locator("summary").click();
    await expect(card.locator(".adv-badge--visibility").first()).toBeVisible(); // in the rows of the table, where the card has no room
    await expect(page.locator("article.card[data-route-id='A'] .adv-chip--road")).toContainText(/US 287 · mile \d+–\d+ · not an Interstate/);
    await expect(page.locator("#results-headline")).toHaveText("Route B is recommended");
  });

  test("advisories never change a level: the verdict and the ranking are the same words as before", async ({ page }) => {
    await planExample(page);
    await expect(page.locator("#results-headline")).toHaveText("Route B is recommended");
    await expect(page.locator("article.card").first().locator(".tag--recommended")).toBeVisible();
  });
});

test.describe("checkpoints", () => {
  test("a pass has its own row with name or 'High point', height and freezing level, and a pin on the map", async ({ page }) => {
    await planExample(page);
    const card = page.locator("article.card").first();
    await card.locator("summary").click();
    const pass = card.locator("tr[data-pass]").first();
    await expect(pass).toBeVisible();
    await expect(pass).toContainText(/\d{1,2},\d{3}\s?ft/);
    await expect(pass).toContainText(/freezing level/);
    await expect(page.locator(".pin--pass").first()).toBeVisible();
  });

  test("the weather line, the forecast age tag and the night shading are in the rows", async ({ page }) => {
    await planExample(page);
    const card = page.locator("article.card[data-route-id='A']");
    await card.locator("summary").click();
    await expect(card.locator(".cp-table thead")).toContainText("Conditions");
    await expect(card.locator(".cond__temp").first()).toContainText(/\d°F/);
    await expect(card.locator(".cond__sky").first()).toContainText(/snow|rain|clear|cloud|fog/i);
    // Route A arrives in the evening: some rows are after dark
    await expect(card.locator("tr.is-night").first()).toBeVisible();
  });

  test("the popup of a pass names it and lists the advisories that cover the mile", async ({ page }) => {
    await planExample(page);
    const card = page.locator("article.card").first();
    await card.locator("summary").click();
    await card.locator("tr[data-pass] + tr .link-btn").first().click();
    const popup = page.locator(".cp-popup");
    await expect(popup).toBeVisible();
    await expect(popup.locator(".cp-popup__pass")).toContainText(/ft/);
    await expect(popup).toContainText("Conditions");
  });
});

test.describe("forecast age, now, closures", () => {
  test("the strip says the model run, the age, the conditions at both ends, and Refresh asks again", async ({ page, collected }) => {
    await planExample(page);
    const strip = page.locator(".cstrip");
    await expect(strip).toContainText("Denver now");
    await expect(strip).toContainText("Demo weather · not a real forecast"); // fixture mode: made-up storms, not a model run
    await expect(strip).toContainText("NWS alert");
    const before = collected.apiRequests.filter((p) => p === "/api/plan").length;
    await strip.getByRole("button", { name: /Refresh/ }).click();
    await expect(page.locator("#results-headline")).toBeVisible();
    await expect.poll(() => collected.apiRequests.filter((p) => p === "/api/plan").length).toBeGreaterThan(before);
  });

  test("a real forecast says the model run, where it ends, and the thermometer where there is one", async ({ page }) => {
    await page.route("**/api/plan?*", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.meta.weather_model = "HRRR";
      body.meta.weather_run_utc = "2026-12-10T14:00:00Z";
      body.meta.hrrr_until_utc = "2026-12-10T22:00:00Z"; // the trip arrives after it
      body.conditions_now.origin = {
        ...body.conditions_now.origin,
        source: "observed",
        station: "KDEN",
        time_utc: "2026-12-10T14:53:00Z",
        temp_f: 43,
        condition: "clear",
      };
      await route.fulfill({ response: res, json: body });
    });
    await planExample(page);
    const strip = page.locator(".cstrip");
    await expect(strip).toContainText(/Denver now 43°F clear \(KDEN 7:53 AM MST\)/);
    await expect(strip).toContainText(/Forecast HRRR 14Z run, then a global model after .* · updated just now/);
    await expect(strip).toContainText("Salt Lake City now"); // the other end stays the forecast
    expect((await strip.innerText()).match(/\(K[A-Z]+ /g)).toHaveLength(1); // one station, not two
  });

  test("missing road elevation is said where the driver looks, and a pass every route crosses has its warning", async ({ page }) => {
    await page.route("**/api/plan?*", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.meta.elevation = "unavailable";
      body.warnings.push({ code: "elevation_unavailable", message: "x", params: {} });
      body.warnings.push({ code: "all_routes_cross_pass", message: "x", params: { name: "Snoqualmie Pass", elevation_ft: 3022 } });
      await route.fulfill({ response: res, json: body });
    });
    await planExample(page);
    const strip = page.locator(".cstrip");
    await expect(strip).toContainText("Road elevation unavailable: passes not checked.");
    await expect(strip).toContainText(/Every route crosses Snoqualmie Pass \(3,022\s?ft\)/);
  });

  test("the footer says closures and chain laws are not checked and links each state's 511 page", async ({ page }) => {
    await planExample(page);
    const note = page.locator(".closures");
    await expect(note).toContainText("Road closures and chain laws are not checked");
    const links = note.locator("a");
    expect(await links.count()).toBeGreaterThanOrEqual(2);
    for (const a of await links.all()) {
      await expect(a).toHaveAttribute("href", /^https:\/\//);
      await expect(a).toHaveAttribute("rel", /noopener/);
      await expect(a).toHaveAttribute("target", "_blank");
    }
  });

  test("a departure more than 48 h away says to look again before leaving", async ({ page }) => {
    await page.route("**/api/plan?*", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.meta.far_departure = true;
      body.meta.departure_lead_h = 60;
      await route.fulfill({ response: res, json: body });
    });
    await planExample(page);
    await expect(page.locator(".banner__far")).toContainText("60 h away");
  });
});

test.describe("departure and places", () => {
  test("Leave now sets the departure to the next 5 minutes on the origin's clock and plans the trip", async ({ page, collected }, info) => {
    desktopOnly(info);
    await open(page);
    await expect(page.getByRole("button", { name: /Denver → Salt Lake City/ })).toBeEnabled();
    await page.getByLabel("Origin").fill("Denver, CO");
    await page.getByLabel("Destination").fill("Salt Lake City, UT");
    await page.getByRole("button", { name: "Leave now" }).click();
    await expect(page.locator("#results-headline")).toBeVisible();
    // the frozen clock is 15:00 UTC: 8:00 AM in Denver, written on the origin's clock whatever the browser's zone
    await expect(page.locator(".summary__departs")).toContainText("Thu, Dec 10, 8:00 AM MST");
    // the link says it on the origin's clock too, with no zone
    expect(page.url()).toContain("departure=2026-12-10T08:00");
    expect(page.url()).not.toContain("tz=");
    expect(collected.apiRequests.filter((p) => p === "/api/plan")).toHaveLength(1);
    await page.getByRole("button", { name: "Edit trip" }).click();
    await expect(page.getByLabel(/Departure time zone/)).toHaveValue("");
    await expect(page.getByLabel("Departure", { exact: true })).toHaveValue("2026-12-10T08:00");
  });

  test.describe("a browser in another zone", () => {
    test.use({ timezoneId: "America/Argentina/Buenos_Aires" });

    test("a departure the person types is read on the origin's clock: the browser's zone is never sent", async ({ page }, info) => {
      desktopOnly(info);
      await open(page);
      await expect(page.getByRole("button", { name: /Denver → Salt Lake City/ })).toBeEnabled();
      await page.getByLabel("Origin").fill("Denver, CO");
      await page.getByLabel("Destination").fill("Salt Lake City, UT");
      // 11:30 is noon-ish in Denver and 14:30 in Buenos Aires: read in the browser's zone it would be another trip.
      const typed = "2026-12-10T11:30";
      await page.getByLabel("Departure", { exact: true }).fill(typed);
      const sent = page.waitForRequest((r) => /\/api\/plan\?/.test(r.url()));
      await page.getByRole("button", { name: "Find routes" }).click();
      const url = new URL((await sent).url());
      expect(url.searchParams.has("tz")).toBe(false);
      expect(url.searchParams.get("departure")).toBe(typed);
      await expect(page.locator("#results-headline")).toBeVisible();
    });

    test("the untouched default is an instant: it goes in UTC, not in the browser's zone, and the form then reads on the origin's clock", async ({ page }, info) => {
      desktopOnly(info);
      await open(page);
      await expect(page.getByRole("button", { name: /Denver → Salt Lake City/ })).toBeEnabled();
      await page.getByLabel("Origin").fill("Denver, CO");
      await page.getByLabel("Destination").fill("Salt Lake City, UT");
      const sent = page.waitForRequest((r) => /\/api\/plan\?/.test(r.url()));
      await page.getByRole("button", { name: "Find routes" }).click();
      const url = new URL((await sent).url());
      expect(url.searchParams.get("tz")).toBe("UTC");
      await expect(page.locator("#results-headline")).toBeVisible();
      expect(page.url()).not.toContain("tz=");
      await page.getByRole("button", { name: "Edit trip" }).click();
      await expect(page.getByLabel(/Departure time zone/)).toHaveValue("");
      await expect(page.getByLabel("Departure", { exact: true })).toHaveValue(/^2026-12-10T\d\d:00$/);
    });
  });

  test("+2 h and +6 h move the departure and update the routes", async ({ page }, info) => {
    desktopOnly(info);
    await open(page, DENVER_QUERY);
    await expect(page.locator(".summary__departs")).toContainText("9:00 AM MST");
    await page.getByRole("button", { name: /Leave 2 hours later/ }).click();
    await expect(page.locator(".summary__departs")).toContainText("11:00 AM MST");
    await page.getByRole("button", { name: /Leave 6 hours later/ }).click();
    await expect(page.locator(".summary__departs")).toContainText("5:00 PM MST");
  });

  test("a name with several places shows the others; picking one plans the trip again with it", async ({ page, collected }) => {
    let calls = 0;
    await page.route("**/api/plan?*", async (route) => {
      const url = new URL(route.request().url());
      calls += 1;
      if (url.searchParams.get("origin") === "Springfield, MO") return route.continue({ url: route.request().url().replace("Springfield%2C%20MO", "Denver%2C%20CO") });
      const res = await route.fetch();
      const body = await res.json();
      body.request.origin.candidates = [
        { query: "Springfield, MO", label: "Springfield, MO", lat: 37.2, lon: -93.3 },
        { query: "Springfield, MA", label: "Springfield, MA", lat: 42.1, lon: -72.6 },
      ];
      await route.fulfill({ response: res, json: body });
    });
    await planExample(page);
    const others = page.locator(".summary__others");
    await expect(others).toContainText("Other matches for");
    await expect(others.getByRole("button")).toHaveCount(2);
    await others.getByRole("button", { name: /Springfield, MO/ }).click();
    await expect.poll(() => calls).toBe(2);
    expect(collected.apiRequests.filter((p) => p === "/api/plan")).toHaveLength(2);
  });

  test("the loading card names the steps and moves along them", async ({ page }) => {
    await page.route("**/api/plan?*", async (route) => {
      await new Promise((r) => setTimeout(r, 3200));
      await route.continue();
    });
    await open(page, DENVER_QUERY);
    const steps = page.locator(".loading-steps li");
    await expect(steps).toHaveCount(4);
    await expect(steps.first()).toContainText("Finding the places");
    await expect(page.locator(".loading-steps li[aria-current='step']")).toContainText("Routing on the road network", { timeout: 4000 });
    await expect(page.locator("#results-headline")).toBeVisible();
  });
});

test.describe("units", () => {
  test("metric switches distances, temperatures, speeds and heights, keeps mile markers, and survives a reload", async ({ page }, info) => {
    desktopOnly(info);
    await open(page, DENVER_QUERY);
    await expect(page.locator(".banner__facts")).toContainText("525.7 mi");
    await page.getByRole("group", { name: "Units" }).getByRole("button", { name: /Metric units/ }).click();
    await expect(page.locator(".banner__facts")).toContainText(/846\.0\skm/);
    expect(page.url()).toContain("units=metric");
    const card = page.locator("article.card").first();
    await card.locator("summary").click();
    await expect(card.locator(".cond__temp").first()).toContainText("°C");
    await expect(card.locator(".cp-table thead")).toContainText("Wind km/h");
    await expect(card.locator("tr[data-pass]").first()).toContainText(/\d,?\d{3}\s?m\b/);
    // a mile marker is an address on a US road: it stays in miles
    await expect(card.locator(".cp-table tbody th .link-btn").nth(1)).toHaveText("25");
    await page.reload();
    await expect(page.locator(".banner__facts")).toContainText("km");
    await page.getByRole("group", { name: "Units" }).getByRole("button", { name: /Imperial units/ }).click();
    await expect(page.locator(".banner__facts")).toContainText("525.7 mi");
    expect(page.url()).not.toContain("units=");
  });
});

test.describe("driver view and fleet board", () => {
  test("the driver view shows the sky, the advisories and the pass ahead for the next stretch", async ({ page }, info) => {
    desktopOnly(info);
    await planExample(page);
    await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Driver view" }).click();
    // The plan on screen opens straight away: no "no trip selected" page and no second click.
    await expect(page.locator(".driver__card").first()).toBeVisible();
    await expect(page.locator(".driver__sky")).toContainText(/°F/);
    await expect(page.locator(".driver__chips .adv-chip").first()).toBeVisible();
    await expect(page.locator(".driver__card--pass")).toContainText(/ft in /);
  });

  test("the fleet board has an Advisories column", async ({ page }, info) => {
    desktopOnly(info);
    await planExample(page);
    await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Fleet board" }).click();
    await page.getByRole("button", { name: /Load a sample fleet|Sample/i }).first().click();
    await expect(page.locator(".fleet__table thead")).toContainText("Advisories");
    await expect(page.locator(".fleet__table .fleet__alerts, .fleet__table .fleet__none").first()).toBeVisible();
  });
});

test.describe("first screen", () => {
  test("the verdict and the first card's title stay above the fold at 1366 x 768", async ({ page }, info) => {
    desktopOnly(info);
    await open(page, DENVER_QUERY);
    await expect(page.locator("#results-headline")).toBeVisible();
    const title = await page.locator("article.card .card__title").first().boundingBox();
    expect((title?.y ?? 0) + (title?.height ?? 0)).toBeLessThanOrEqual(768);
  });
});

const SMOKE = [
  { lang: "es", leaveNow: "Salir ahora", conditions: "Condiciones", closures: /no se revisan/, fresh: /Clima de demostración · no es un pronóstico real/, units: "Unidades", chip: /Demo Winter Storm Warning · milla \d+–\d+ · hasta/ },
  { lang: "en", leaveNow: "Leave now", conditions: "Conditions", closures: /are not checked/, fresh: /Demo weather · not a real forecast/, units: "Units", chip: /Demo Winter Storm Warning · mile \d+–\d+ · until/ },
  { lang: "fr", leaveNow: "Partir maintenant", conditions: "Conditions", closures: /ne sont pas vérifiées/, fresh: /Météo de démonstration · pas une vraie prévision/, units: "Unités", chip: /Démo Winter Storm Warning · mile \d+–\d+ · jusqu’à/ },
  { lang: "pt", leaveNow: "Sair agora", conditions: "Condições", closures: /não são verificados/, fresh: /Tempo de demonstração · não é uma previsão real/, units: "Unidades", chip: /Demo Winter Storm Warning · milha \d+–\d+ · até/ },
] as const;

for (const l of SMOKE) {
  test(`smoke in ${l.lang}: the new surfaces are written in the language`, async ({ page }, info) => {
    desktopOnly(info);
    await open(page, `lang=${l.lang}`);
    await expect(page.getByRole("button", { name: l.leaveNow })).toBeVisible();
    await open(page, `lang=${l.lang}&${DENVER_QUERY}`);
    await expect(page.locator("#results-headline")).toBeVisible();
    await expect(page.locator(".cstrip")).toContainText(l.fresh);
    await expect(page.locator(".cstrip .adv-chip").first()).toContainText(l.chip);
    await expect(page.locator(".closures")).toContainText(l.closures);
    await expect(page.getByRole("group", { name: l.units })).toBeVisible();
    const card = page.locator("article.card").first();
    await card.locator("summary").click();
    await expect(card.locator(".cp-table thead")).toContainText(l.conditions);
    await expect(card.locator("tr[data-pass]").first()).toBeVisible();
    // nothing is left as a raw catalog key
    await expect(page.locator("body")).not.toContainText(/\b(adv|nws|fresh|cond|pass|lead|closures|units|shift)\.[a-zA-Z]+/);
  });
}
