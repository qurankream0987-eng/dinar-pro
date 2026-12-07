/** G-10 browser script, driven by api-server/test/g10-email-auth-browser-journey.test.ts. */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { chromium } from "@playwright/test";

const base = process.env.G10_WEB_BASE;
const email = process.env.G10_EMAIL;
const phone = process.env.G10_PHONE;
const report = { checks: [], pageErrors: [], consoleErrors: [], failedRequests: [] };
const PASSWORD = "first passphrase 123";
const NEW_PASSWORD = "second passphrase 456";
async function latestCode(after) {
  for (let i = 0; i < 100; i++) {
    const mails = existsSync(process.env.G10_MAILBOX) ? JSON.parse(readFileSync(process.env.G10_MAILBOX, "utf8")) : [];
    const mine = mails.filter((m) => m.to === email);
    if (mine.length > after) return { code: mine.at(-1).text.match(/\b(\d{6})\b/)[1], count: mine.length };
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("no email code arrived");
}
let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH ?? process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const context = await browser.newContext({ baseURL: base, viewport: { width: 390, height: 900 }, locale: "ar", reducedMotion: "reduce" });
  await context.route("https://fonts.googleapis.com/**", (r) => r.fulfill({ status: 200, contentType: "text/css", body: "" }));
  await context.route("https://fonts.gstatic.com/**", (r) => r.fulfill({ status: 200, body: "" }));
  const page = await context.newPage();
  page.on("response", async (r) => { if (r.status() >= 400 && r.url().includes("/api/")) report.failedRequests.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()} ${(await r.text().catch(() => "")).slice(0, 120)}`); });
  page.on("pageerror", (e) => report.pageErrors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/401|Unauthorized/.test(m.text())) report.consoleErrors.push(m.text()); });

  await page.goto("/register", { waitUntil: "domcontentloaded" });
  await page.getByTestId("email-signup-panel").waitFor({ timeout: 30_000 });
  report.checks.push("signup-panel");
  await page.getByTestId("input-signup-email").fill(email);
  await page.getByTestId("button-signup-email-code").click();
  await page.getByTestId("status-email-code-sent").waitFor();
  report.checks.push("code-sent");
  const first = await latestCode(0);
  await page.getByTestId("input-signup-email-code").fill(first.code);
  await page.getByTestId("button-signup-email-verify").click();
  const form = page.getByTestId("email-signup-panel").locator("form");
  await form.locator('input[name="displayName"]').waitFor();
  await form.locator('input[name="displayName"]').fill("مستخدم البريد");
  await form.locator('input[name="phoneNumber"]').fill(phone);
  await form.locator('input[name="phoneNumberConfirm"]').fill(phone);
  await form.locator('input[name="password"]').fill(PASSWORD);
  await form.locator('input[name="confirmPassword"]').fill(PASSWORD);
  await form.locator('input[name="acceptTerms"]').check({ force: true });
  await page.getByTestId("button-email-signup-create").click();
  await page.waitForFunction(async () => Boolean((await (await fetch("/api/auth/me", { credentials: "include" })).json()).user?.id), null, { timeout: 30_000 });
  report.checks.push("signed-in");

  await context.clearCookies();
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await page.getByTestId("button-forgot-password").click();
  await page.getByTestId("password-reset-panel").waitFor();
  report.checks.push("reset-panel");
  await page.getByTestId("input-reset-email").fill(email);
  await page.getByTestId("button-reset-request").click();
  const reset = await latestCode(first.count);
  await page.getByTestId("input-reset-code").fill(reset.code);
  const panel = page.getByTestId("password-reset-panel");
  await panel.locator('input[name="password"]').fill(NEW_PASSWORD);
  await panel.locator('input[name="confirmPassword"]').fill(NEW_PASSWORD);
  await page.getByTestId("button-reset-submit").click();
  await page.getByTestId("button-auth-submit").waitFor();
  report.checks.push("reset-done");
  const login = await page.evaluate(async ({ phone, password }) => (await fetch("/api/auth/login", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ phoneCountryCode: "+962", phoneNumber: phone, password }) })).status, { phone, password: NEW_PASSWORD });
  if (login !== 200) throw new Error(`sign-in with the new password failed: ${login}`);
  const old = await page.evaluate(async ({ phone, password }) => (await fetch("/api/auth/login", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ phoneCountryCode: "+962", phoneNumber: phone, password }) })).status, { phone, password: PASSWORD });
  if (old === 200) throw new Error("the old password still works");
  report.checks.push("signed-in-new-password");
} catch (error) {
  report.failure = String(error?.stack ?? error);
} finally {
  await browser?.close();
  writeFileSync(process.env.G10_RESULT, JSON.stringify(report));
}
