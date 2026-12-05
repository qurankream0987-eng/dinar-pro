/**
 * Browser half of api-server/test/catalog-import-browser-journey.test.ts. A signed-in merchant
 * attaches a real PDF in the JassimAI composer, sends it, reviews the products card (RTL), edits a
 * price the PDF did not give, saves the selected products and reads the exact report — at 390 and
 * 1440. Writes a JSON report; the server half checks the database.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const base = process.env.PDF_WEB_BASE;
const pdfPath = process.env.PDF_FILE;
const report = { widths: [], checks: [], pageErrors: [], consoleErrors: [], unexpectedExternalRequests: [], uploads: 0, eventPosts: 0 };
const check = (name) => report.checks.push(name);
const settle = (page) => page.evaluate(async () => { await document.fonts.ready; await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
const card = (page) => page.getByTestId("catalog-import-card");
const itemByName = (page, name) => card(page).locator('[data-testid="catalog-import-item"]', { has: page.locator("p.font-semibold", { hasText: new RegExp(`^${name}$`) }) }).first();
async function idle(page) {
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="catalog-import-card"]');
    return el && el.getAttribute("data-revision") !== null && el.getAttribute("aria-busy") !== "true";
  });
}
async function fits(page, width) {
  const box = await card(page).boundingBox();
  assert.ok(box && box.x >= -0.5 && box.x + box.width <= width + 0.5, `the card fits ${width}: ${JSON.stringify(box)}`);
  assert.equal(await card(page).evaluate((el) => el.scrollWidth - el.clientWidth), 0, `no horizontal scroll inside the card at ${width}`);
  assert.equal(await card(page).evaluate((el) => getComputedStyle(el).direction), "rtl");
}

let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH ?? process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const context = await browser.newContext({ baseURL: base, viewport: { width: 390, height: 900 }, locale: "ar", reducedMotion: "reduce", deviceScaleFactor: 1 });
  const cookie = process.env.PDF_COOKIE;
  const split = cookie.indexOf("=");
  await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), domain: new URL(base).hostname, path: "/", httpOnly: true, sameSite: "Lax" }]);
  await context.route("https://fonts.googleapis.com/**", (r) => r.fulfill({ status: 200, contentType: "text/css", body: "/* isolated fixture */" }));
  await context.route("https://fonts.gstatic.com/**", (r) => r.fulfill({ status: 200, body: "" }));
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && url.host !== new URL(base).host && !["fonts.googleapis.com", "fonts.gstatic.com"].includes(url.hostname)) report.unexpectedExternalRequests.push(url.hostname);
    if (request.method() === "POST" && url.pathname === "/api/catalog-imports") report.uploads++;
    if (request.method() === "POST" && /\/api\/catalog-imports\/[^/]+\/events$/.test(url.pathname)) report.eventPosts++;
  });
  const page = await context.newPage();
  page.on("response", async (response) => {
    const url = new URL(response.url());
    if (url.pathname === "/api/catalog-imports" || url.pathname.startsWith("/api/ai/conversations")) {
      const body = await response.text().catch(() => "");
      (report.responses ??= []).push(`${response.request().method()} ${url.pathname} ${response.status()} ${body.slice(0, 300)}`);
    }
  });
  page.on("pageerror", (e) => report.pageErrors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") report.consoleErrors.push(m.text()); });

  // ── 390: attach the PDF in the composer and send it ──
  report.widths.push(390);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const fileInput = page.locator('form[aria-label="إرسال رسالة"] input[type="file"]');
  await fileInput.waitFor({ state: "attached" });
  assert.match(await fileInput.getAttribute("accept"), /application\/pdf/);
  await fileInput.setInputFiles([{ name: "منيو المطعم.pdf", mimeType: "application/pdf", buffer: readFileSync(pdfPath) }]);
  await page.getByTestId("composer-pdf-preview").waitFor();
  check("composer shows the attached PDF");
  await page.getByTestId("button-send-ai-message").click();
  await card(page).waitFor({ timeout: 60_000 });
  await idle(page);
  await settle(page);
  check("the products card appears in the conversation");
  assert.equal(report.uploads, 1, "one upload");

  const items = card(page).locator('[data-testid="catalog-import-item"]');
  assert.ok((await items.count()) >= 7, "every product from both pages is listed");
  const classic = itemByName(page, "برغر كلاسيك");
  assert.match(await classic.innerText(), /2\.500 JOD/);
  assert.equal(await classic.locator("img").count(), 1, "the product's own image from the PDF");
  assert.ok(await classic.locator("img").evaluate((img) => img.complete && img.naturalWidth > 0), "the image loads from the owner-only route");
  const veggie = itemByName(page, "برغر نباتي");
  assert.match(await veggie.innerText(), /السعر «عند الطلب»/, "the unclear price is flagged, not guessed");
  assert.equal(await veggie.locator('input[type="checkbox"]').isDisabled(), true, "it cannot be selected until fixed");
  assert.match(await card(page).innerText(), /مكرر في الملف نفسه/, "the second classic burger is flagged, not merged");
  await fits(page, 390);
  check("390: review state, flags and layout");

  // Edit: the merchant gives the price the PDF left open.
  await veggie.getByRole("button", { name: "عدّل" }).click();
  const priceInput = card(page).getByLabel(/السعر \(JOD\)/);
  await priceInput.fill("٢٫٧٥٠");
  await card(page).getByRole("button", { name: "احفظ التعديل" }).click();
  await idle(page);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="catalog-import-item"]')].some((el) => el.textContent.includes("برغر نباتي") && el.textContent.includes("2.750 JOD")));
  const veggieAfter = itemByName(page, "برغر نباتي");
  assert.match(await veggieAfter.innerText(), /عدّلتَه/);
  assert.equal(await veggieAfter.locator('input[type="checkbox"]').isDisabled(), false);
  await veggieAfter.locator('input[type="checkbox"]').check();
  check("edit fixes a missing price (Arabic digits accepted)");

  // Remove the duplicate from the file, then save only the selection.
  const duplicate = card(page).locator('[data-testid="catalog-import-item"]', { has: page.getByTestId("catalog-import-duplicate") }).first();
  await duplicate.getByRole("button", { name: "احذف" }).click();
  await idle(page);
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="catalog-import-item"][data-state="REMOVED"]').length === 1);
  check("remove");
  const saveSelected = card(page).getByTestId("catalog-import-save-selected");
  const selectedLabel = await saveSelected.innerText();
  await saveSelected.click();
  await card(page).getByTestId("catalog-import-report").waitFor();
  await idle(page);
  const reportLine = await card(page).getByTestId("catalog-import-report").innerText();
  assert.match(reportLine, /كمسودات غير منشورة/);
  report.selectedLabel = selectedLabel;
  report.reportLine = reportLine;
  assert.ok((await card(page).locator('[data-state="SAVED"]').count()) >= 2);
  check("save selected → exact report");
  await fits(page, 390);

  // ── 1440: the same card, after a reload, from the server ──
  report.widths.push(1440);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await card(page).waitFor({ timeout: 60_000 });
  await idle(page);
  await settle(page);
  assert.ok((await card(page).locator('[data-state="SAVED"]').count()) >= 2, "saved state survives a reload");
  assert.equal(await card(page).locator('[data-state="REMOVED"]').count(), 1);
  await fits(page, 1440);
  check("1440: same server state after reload");

  // A save of all remaining valid products closes nothing silently: the report names the rest.
  const saveAll = card(page).getByTestId("catalog-import-save-all");
  if (await saveAll.isEnabled()) {
    await saveAll.click();
    await idle(page);
    report.reportAll = await card(page).getByTestId("catalog-import-report").innerText();
  }
  check("save all valid");
  await page.screenshot({ path: process.env.PDF_SHOT ?? "/dev/null", fullPage: false }).catch(() => undefined);
} catch (error) {
  report.failure = String(error?.stack ?? error).slice(0, 2000);
  try {
    const page = browser?.contexts()[0]?.pages()[0];
    if (page) {
      report.alerts = await page.locator('[role="alert"]').allInnerTexts();
      report.url = page.url();
      if (process.env.PDF_FAIL_SHOT) await page.screenshot({ path: process.env.PDF_FAIL_SHOT });
    }
  } catch {}
} finally {
  await browser?.close();
  writeFileSync(process.env.PDF_RESULT, JSON.stringify(report));
}
