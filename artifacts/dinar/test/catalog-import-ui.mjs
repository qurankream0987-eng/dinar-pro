/**
 * Browser half of api-server/test/catalog-import-browser-journey.test.ts. A signed-in merchant
 * attaches a real PDF in the JassimAI composer, sends it, reviews every product as the marketplace
 * product card (RTL), sets the publication data, edits a price the PDF did not give, confirms the
 * publication explicitly and sees the published products as the real listings — at 390 and 1440.
 * Writes a JSON report; the server half checks the database.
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
const itemByName = (page, name) => card(page).locator('[data-testid="catalog-import-item"]', { has: page.locator("h3.ai-result-card-title", { hasText: new RegExp(`^${name}$`) }) }).first();
const ownPublished = (page) => page.evaluate(async () => (await (await fetch("/api/listings?own=true", { credentials: "include" })).json()).filter((row) => row.status === "PUBLISHED").map((row) => row.title));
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
  // G-13: PDF upload is offered once /auth/me reports the switch on (DINAR_CATALOG_IMPORT).
  await page.waitForFunction(() => document.querySelector('form[aria-label="إرسال رسالة"] input[type="file"]')?.getAttribute("accept")?.includes("application/pdf"), null, { timeout: 15000 });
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
  // Every product is the marketplace product card (the one buyers see), marked as an unpublished preview.
  assert.equal(await card(page).locator(".ai-result-card").count(), await items.count(), "one product card per product");
  assert.equal(await card(page).getByTestId("catalog-import-live").count(), 0, "nothing is live before approval");
  assert.ok((await card(page).getByText("معاينة — غير منشور").count()) >= 7);
  const classic = itemByName(page, "برغر كلاسيك");
  assert.match(await classic.locator(".ai-result-card-price").innerText(), /2[.٫,]500/);
  const photo = classic.locator(".ai-result-card img").first();
  await photo.scrollIntoViewIfNeeded();
  await photo.evaluate((img) => (img.complete && img.naturalWidth > 0) || new Promise((resolve, reject) => { img.addEventListener("load", resolve, { once: true }); img.addEventListener("error", () => reject(new Error(`photo failed: ${img.src}`)), { once: true }); }));
  report.photoSrc = await photo.getAttribute("src");
  assert.ok(await photo.evaluate((img) => img.naturalWidth > 0), "the product's own photo from the PDF, from the owner-only route");
  report.previewHref = await classic.locator("a.ai-result-card").getAttribute("href");
  assert.match(await classic.innerText(), /اختر التصنيف/, "publication data is not guessed");
  assert.equal(await classic.locator('input[type="checkbox"]').isDisabled(), true);
  const veggie = itemByName(page, "برغر نباتي");
  assert.match(await veggie.innerText(), /السعر «عند الطلب»/, "the unclear price is flagged, not guessed");
  assert.match(await card(page).innerText(), /مكرر في الملف نفسه/, "the second classic burger is flagged, not merged");
  await fits(page, 390);
  if (process.env.PDF_SHOT) await card(page).screenshot({ path: process.env.PDF_SHOT.replace(/\.png$/, "-390-review.png") });
  check("390: product cards, preview state, flags and layout");

  // Publication data for the whole batch, chosen by the merchant.
  await card(page).getByTestId("catalog-import-settings-category").selectOption("other");
  await card(page).getByTestId("catalog-import-settings-area").fill("خلدا");
  await card(page).getByTestId("catalog-import-settings-fulfilment").selectOption("PICKUP");
  await card(page).getByTestId("catalog-import-settings-apply").click();
  await idle(page);
  await page.waitForFunction(() => {
    const el = [...document.querySelectorAll('[data-testid="catalog-import-item"]')].find((node) => node.querySelector("h3")?.textContent === "برغر كلاسيك");
    return el && !el.querySelector('input[type="checkbox"]')?.disabled;
  });
  check("publication settings for the batch");

  // Edit: the merchant gives the price the PDF left open, and a description.
  await itemByName(page, "برغر نباتي").getByRole("button", { name: "عدّل" }).click();
  const editor = card(page).getByTestId("catalog-import-editor");
  await editor.getByLabel(/السعر \(JOD\)/).fill("٢٫٧٥٠");
  await editor.getByTestId("catalog-import-editor-description").fill("برغر نباتي بالفطر والخضار المشوية");
  await editor.getByTestId("catalog-import-editor-save").click();
  await idle(page);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="catalog-import-item"]')].some((el) => el.querySelector("h3")?.textContent === "برغر نباتي" && /2[.٫,]750/.test(el.querySelector(".ai-result-card-price")?.textContent ?? "")));
  const veggieAfter = itemByName(page, "برغر نباتي");
  assert.match(await veggieAfter.innerText(), /عدّلتَه/);
  assert.equal(await veggieAfter.locator('input[type="checkbox"]').isDisabled(), false);
  await veggieAfter.locator('input[type="checkbox"]').check();
  check("edit fixes a missing price (Arabic digits accepted) and writes a description");

  // Remove the duplicate from the file, then publish only the selection, after an explicit confirmation.
  const duplicate = card(page).locator('[data-testid="catalog-import-item"]', { has: page.getByTestId("catalog-import-duplicate") }).first();
  await duplicate.getByRole("button", { name: "احذف" }).click();
  await idle(page);
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="catalog-import-item"][data-state="REMOVED"]').length === 1);
  check("remove");
  const publishSelected = card(page).getByTestId("catalog-import-publish-selected");
  const selectedLabel = await publishSelected.innerText();
  const postsBefore = report.eventPosts;
  await publishSelected.click();
  const confirm = card(page).getByTestId("catalog-import-publish-confirm");
  await confirm.waitFor();
  assert.equal(await confirm.isDisabled(), true, "publishing waits for the phone consent");
  await card(page).getByTestId("catalog-import-share-phone").check();
  assert.match(await card(page).getByTestId("catalog-import-publish-confirm-group").innerText(), /يظهر للمشترين فورًا/);
  assert.equal(report.eventPosts, postsBefore, "the first press only asks; nothing is sent");
  assert.deepEqual(await ownPublished(page), [], "nothing published before the merchant confirms");
  check("publish asks for explicit confirmation first");
  await confirm.click();
  await card(page).getByTestId("catalog-import-report").waitFor();
  await idle(page);
  const reportLine = await card(page).getByTestId("catalog-import-report").innerText();
  assert.match(reportLine, /نُشر \d+ منتج/);
  report.selectedLabel = selectedLabel;
  report.reportLine = reportLine;
  // Owner decision: a product with a photo in the PDF is published; one without is kept as a draft.
  assert.match(reportLine, /مسود/, "the report says which were kept as drafts and why");
  assert.ok((await card(page).locator('[data-state="PUBLISHED"]').count()) >= 1);
  assert.ok((await card(page).locator('[data-state="SAVED"]').count()) >= 1);
  // A published product is shown as the real listing read back from the catalog, linking to its page.
  const live = itemByName(page, "برغر كلاسيك");
  await live.getByTestId("catalog-import-published").waitFor();
  const href = await live.locator("a.ai-result-card").getAttribute("href");
  assert.match(href, /^\/listings\/[0-9a-f-]{36}$/, "a real listing link");
  report.liveHref = href;
  const published = await ownPublished(page);
  assert.ok(published.includes("برغر كلاسيك") && !published.includes("برغر نباتي"), "no photo: never public");
  check("confirm → published products, exact report, live cards");
  await fits(page, 390);

  // ── 1440: the same card, after a reload, from the server ──
  report.widths.push(1440);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await card(page).waitFor({ timeout: 60_000 });
  await idle(page);
  await settle(page);
  assert.ok((await card(page).locator('[data-state="PUBLISHED"]').count()) >= 1, "published state survives a reload");
  assert.ok((await card(page).locator('[data-state="SAVED"]').count()) >= 1, "draft state survives a reload");
  assert.ok((await card(page).getByTestId("catalog-import-live").count()) >= 1);
  assert.equal(await card(page).locator('[data-state="REMOVED"]').count(), 1);
  await fits(page, 1440);
  if (process.env.PDF_SHOT) await card(page).screenshot({ path: process.env.PDF_SHOT.replace(/\.png$/, "-1440-published.png") });
  check("1440: same server state after reload");

  // «Publish all ready» also asks first, and the report names what stays and why.
  const publishAll = card(page).getByTestId("catalog-import-publish-all");
  if (await publishAll.isEnabled()) {
    await publishAll.click();
    await card(page).getByTestId("catalog-import-share-phone").check();
    await card(page).getByTestId("catalog-import-publish-confirm").click();
    await idle(page);
    report.reportAll = await card(page).getByTestId("catalog-import-report").innerText();
  }
  check("publish all ready (confirmed)");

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
