import { resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * Runs against Django in fixture mode serving the production build.
 * `npm run e2e` = build, then test.
 */
const PORT = 8765;
const dist = resolve(import.meta.dirname, "dist");

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: `uv run --directory ../backend python manage.py runserver 127.0.0.1:${PORT} --noreload`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      WTR_MODE: "fixture",
      DJANGO_DEBUG: "1",
      WTR_FRONTEND_DIST: dist,
    },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 768 } } },
    { name: "mobile", use: { ...devices["Desktop Chrome"], viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true } },
  ],
});
