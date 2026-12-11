import { mkdirSync } from "node:fs";
import { expect, open, planExample, test, DENVER_QUERY } from "./helpers";
import type { Page } from "@playwright/test";

/**
 * The same screens in Spanish, English, French and Portuguese.
 * Smoke per language (form, results, reason sentence, table, popup, print, CSV, fleet board), the switch without a
 * reload, detection (address, saved choice, browser), errors by code, and "nothing overflows at 360 px".
 * `I18N_SHOTS=<folder>` also saves a screenshot of the results screen in each language.
 */

interface Lang {
  code: "es" | "en" | "fr" | "pt";
  html: string;
  formHeading: string;
  submit: string;
  headline: RegExp;
  overline: string;
  reason: RegExp;
  notEnglish: RegExp | null;
  tableMile: string;
  popupTitle: RegExp;
  printTitle: string;
  csvStart: string;
  fleetTitle: string;
  name: RegExp;
}

const LANGS: Lang[] = [
  {
    code: "es",
    html: "es",
    formHeading: "Planifica un viaje",
    submit: "Buscar rutas",
    headline: /^Se recomienda la ruta [A-C]$/,
    overline: "Recomendación",
    reason: /ruta [A-C]/i,
    notEnglish: /\b(Route|Same|slower|fewest|avoids)\b/,
    tableMile: "Milla",
    popupTitle: /^Ruta [A-C] · Punto de control \d+ de \d+$/,
    printTitle: "Plan de ruta",
    csvStart: "ruta,recomendada,puesto,punto_de_control,milla,",
    fleetTitle: "Panel de flota",
    name: /ES Español/,
  },
  {
    code: "en",
    html: "en",
    formHeading: "Plan a trip",
    submit: "Find routes",
    headline: /^Route [A-C] is recommended$/,
    overline: "Recommendation",
    reason: /Route [A-C]/,
    notEnglish: null,
    tableMile: "Mile",
    popupTitle: /^Route [A-C] · Checkpoint \d+ of \d+$/,
    printTitle: "Route plan",
    csvStart: "route,recommended,rank,checkpoint,mile,",
    fleetTitle: "Fleet board",
    name: /EN English/,
  },
  {
    code: "fr",
    html: "fr",
    formHeading: "Planifier un trajet",
    submit: "Trouver des itinéraires",
    headline: /^L’itinéraire [A-C] est recommandé$/,
    overline: "Recommandation",
    reason: /itinéraire [A-C]/i,
    notEnglish: /\b(Route|Same|slower|fewest|avoids)\b/,
    tableMile: "Mile",
    popupTitle: /^Itinéraire [A-C] · Point de contrôle \d+ sur \d+$/,
    printTitle: "Plan d’itinéraire",
    csvStart: "itineraire,recommande,rang,point_de_controle,mile,",
    fleetTitle: "Tableau de flotte",
    name: /FR Français/,
  },
  {
    code: "pt",
    html: "pt-BR",
    formHeading: "Planeje uma viagem",
    submit: "Buscar rotas",
    headline: /^A rota [A-C] é a recomendada$/,
    overline: "Recomendação",
    reason: /rota [A-C]/i,
    notEnglish: /\b(Route|Same|slower|fewest|avoids)\b/,
    tableMile: "Milha",
    popupTitle: /^Rota [A-C] · Ponto de controle \d+ de \d+$/,
    printTitle: "Plano de rota",
    csvStart: "rota,recomendada,posicao,ponto_de_controle,milha,",
    fleetTitle: "Painel da frota",
    name: /PT Português/,
  },
];

/** Pick a language with whatever control the width shows: the segmented switch, or the menu button. */
async function chooseLanguage(page: Page, lang: Lang): Promise<void> {
  const group = page.getByRole("group", { name: /^(Language|Idioma|Langue)$/ });
  if (await group.isVisible()) {
    await group.getByRole("button", { name: lang.name }).click();
    await expect(group.getByRole("button", { name: lang.name })).toHaveAttribute("aria-pressed", "true");
  } else {
    await page.getByRole("button", { name: /^(Language|Idioma|Langue|Idioma)[\s\u00A0]*:/ }).click();
    await page.getByRole("menuitemradio", { name: new RegExp(lang.name.source.slice(3)) }).click();
  }
  await expect(page.locator("html")).toHaveAttribute("lang", lang.html);
}

async function noHorizontalOverflow(page: Page, where: string): Promise<void> {
  const wide = await page.evaluate(() => {
    const doc = document.documentElement;
    const offenders: string[] = [];
    if (doc.scrollWidth > window.innerWidth + 1) {
      for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (r.width > 0 && r.right > window.innerWidth + 1 && style.position !== "fixed" && !el.closest(".table-scroll, .leaflet-container, .scroll-x, [data-scroll]")) {
          offenders.push(`${el.tagName.toLowerCase()}.${el.className}`.slice(0, 80));
          if (offenders.length >= 5) break;
        }
      }
    }
    return { scroll: doc.scrollWidth, inner: window.innerWidth, offenders };
  });
  expect(wide.scroll, `${where}: page is wider than the screen (${wide.offenders.join(" | ")})`).toBeLessThanOrEqual(wide.inner + 1);
}

for (const lang of LANGS) {
  test.describe(`language ${lang.code}`, () => {
    test("the form, the results, the reason and the table are in the language", async ({ page, collected }) => {
      await open(page, `lang=${lang.code}`);
      await expect(page.locator("html")).toHaveAttribute("lang", lang.html);
      await expect(page.getByRole("heading", { level: 2, name: lang.formHeading })).toBeVisible();
      await expect(page.getByRole("button", { name: new RegExp(`^${lang.submit}`) })).toBeVisible();
      await expect(page).toHaveTitle(/.+/);
      await noHorizontalOverflow(page, `${lang.code} start`);

      await page.getByRole("button", { name: /Denver → Salt Lake City/ }).click();
      const headline = page.locator("#results-headline");
      await expect(headline).toHaveText(lang.headline);
      await expect(page.locator(".banner__overline")).toHaveText(lang.overline);
      const reason = page.locator(".banner__reason");
      await expect(reason).toHaveText(lang.reason);
      if (lang.notEnglish) await expect(reason).not.toHaveText(lang.notEnglish);

      // The route card's table, opened.
      await page.locator("article.card details summary").first().click();
      await expect(page.locator(".cp-table").first().getByRole("columnheader", { name: lang.tableMile })).toBeVisible();
      await noHorizontalOverflow(page, `${lang.code} results`);

      // The popup of a checkpoint, from its row.
      await page.locator(".cp-table tbody tr:not(.cp-table__stop) .link-btn").first().click();
      await expect(page.locator(".cp-popup__title")).toHaveText(lang.popupTitle);

      expect(collected.problems).toEqual([]);

      const shots = process.env["I18N_SHOTS"];
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.keyboard.press("Escape");
        await page.locator("#results-headline").scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${shots}/results-${lang.code}-${page.viewportSize()?.width}.png`, fullPage: true });
      }
    });

    test("the print sheet and the CSV header are in the language", async ({ page }) => {
      await open(page, `lang=${lang.code}&${DENVER_QUERY}`);
      await expect(page.locator("#results-headline")).toBeVisible();
      await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
      await expect(page.locator(".print-head__app")).toContainText(lang.printTitle);
      await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));

      await page.locator(".banner__actions .export, .banner__actions button[aria-haspopup='menu']").first().click();
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem").nth(1).click()]);
      const { readFileSync } = await import("node:fs");
      const first = readFileSync(await download.path(), "utf8").replace(/^﻿/, "").split("\r\n")[0] ?? "";
      expect(first.startsWith(lang.csvStart), first).toBe(true);
    });

    test("the fleet board and the other views are in the language", async ({ page }) => {
      await open(page, `lang=${lang.code}&view=fleet`);
      await expect(page.locator("#fleet-title")).toHaveText(lang.fleetTitle);
      await noHorizontalOverflow(page, `${lang.code} fleet`);
      await open(page, `lang=${lang.code}&view=driver`);
      await expect(page.locator("#driver-title")).toBeVisible();
      await noHorizontalOverflow(page, `${lang.code} driver`);
    });
  });
}

test.describe("switching and detection", () => {
  test("switching on the results screen rewrites everything without asking the server again", async ({ page, collected }) => {
    await planExample(page);
    await expect(page.locator("#results-headline")).toHaveText(/^Route [A-C] is recommended$/);
    const plansBefore = collected.apiRequests.filter((p) => p === "/api/plan").length;

    await chooseLanguage(page, LANGS[2]!); // fr
    await expect(page.locator("#results-headline")).toHaveText(LANGS[2]!.headline);
    expect(page.url()).toContain("lang=fr");
    expect(await page.evaluate(() => window.localStorage.getItem("wtr.lang"))).toBe("fr");
    expect(collected.apiRequests.filter((p) => p === "/api/plan").length).toBe(plansBefore);
    await expect(page.getByRole("status").filter({ hasText: "Langue : Français" })).toHaveCount(1);

    // The trip in the address stays; the map's own texts follow too.
    expect(page.url()).toContain("origin=");
    await expect(page.locator(".map")).toHaveAttribute("aria-label", "Carte des itinéraires");

    await chooseLanguage(page, LANGS[0]!); // es
    await expect(page.locator("#results-headline")).toHaveText(LANGS[0]!.headline);
    await expect(page.locator(".map")).toHaveAttribute("aria-label", "Mapa de rutas");
    await chooseLanguage(page, LANGS[1]!); // en
    await expect(page.locator("#results-headline")).toHaveText(LANGS[1]!.headline);
  });

  test("a saved choice survives a reload; the address wins over it", async ({ page }) => {
    await open(page, "lang=pt");
    await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");
    await page.goto("/?lang=es");
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    await page.goto("/?lang=xx");
    await expect(page.locator("html")).toHaveAttribute("lang", "es"); // unknown value: the saved choice stands
  });
});

test.describe("browser language", () => {
  test.use({ locale: "fr-CA" });
  test("starts in the browser's language when nothing was chosen", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    await expect(page.getByRole("heading", { level: 2, name: "Planifier un trajet" })).toBeVisible();
  });
});

test.describe("browser language, not supported", () => {
  test.use({ locale: "de-DE" });
  test("falls back to English", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });
});

test.describe("errors by code", () => {
  test("a field error is written from its data, in the active language", async ({ page }) => {
    await page.route("**/api/plan*", (r) =>
      r.fulfill({
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "location_not_found",
            message: "We could not find one or more places.",
            fields: { origin: 'We could not find "Atlantis". Try "City, ST" or "lat, lon".' },
            fields_data: { origin: { code: "place_not_found", params: { query: "Atlantis" } } },
          },
        }),
      }),
    );
    await open(page, `lang=es&${DENVER_QUERY.replace("Denver%2C%20CO", "Atlantis")}`);
    await expect(page.locator(".field__error").first()).toContainText("No pudimos encontrar \"Atlantis\". Prueba con \"Ciudad, ST\" o \"lat, lon\".");
    // The language changes under an error that is already on screen.
    await chooseLanguage(page, LANGS[3]!);
    await expect(page.locator(".field__error").first()).toContainText("Não encontramos \"Atlantis\". Tente \"Cidade, ST\" ou \"lat, lon\".");
  });

  test("a whole-request error is written from its code", async ({ page }) => {
    await page.route("**/api/plan*", (r) =>
      r.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: { code: "upstream_error", message: "x", service: "weather" } }) }),
    );
    await open(page, `lang=fr&${DENVER_QUERY}`);
    await expect(page.getByRole("alert").first()).toContainText("Le service météo n’est pas disponible pour le moment.");
  });

  test("the client's own checks speak the language too", async ({ page }) => {
    await open(page, "lang=pt");
    await expect(page.getByRole("button", { name: /^Buscar rotas/ })).toBeEnabled();
    await page.getByRole("button", { name: /^Buscar rotas/ }).click();
    await expect(page.locator(".field__error").first()).toHaveText("Informe uma origem.");
  });
});
