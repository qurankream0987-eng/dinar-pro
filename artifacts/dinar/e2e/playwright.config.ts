/**
 * Live journeys: a visitor's and an account's whole path on a published site, on a phone and a computer.
 *
 *   E2E_TARGET=acceptance|production   which site (default acceptance)
 *   E2E_PHONE, E2E_PASSWORD            a test account (+ and country code first); without them the
 *                                      account journeys are skipped and said to be skipped
 *
 * They use the real model, so nothing is retried and one page runs at a time. The repository is public and
 * so are a run's log and files: a failure keeps one picture with phone numbers covered (jassim.ts), and the
 * log says where it stopped without the page's text (reporter.ts). No trace, video or HTML report.
 */
import { defineConfig, devices } from "@playwright/test";
import { BASE_URL } from "./site";

export default defineConfig({
  testDir: ".",
  outputDir: "./results",
  timeout: 180_000,
  expect: { timeout: 20_000 },
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [["./reporter.ts"]] : [["list"], ["./reporter.ts"]],
  use: {
    baseURL: BASE_URL,
    locale: "ar",
    timezoneId: "Asia/Amman",
    screenshot: "off",
    trace: "off",
    video: "off",
    ...(process.env.CHROMIUM_PATH ? { launchOptions: { executablePath: process.env.CHROMIUM_PATH } } : {}),
  },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"] } },
    { name: "computer", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
  ],
});
