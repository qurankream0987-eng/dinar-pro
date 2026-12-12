/**
 * Browser half of api-server/test/catalog-import-edge-browser-journey.test.ts (review, axis 8): the cases a
 * merchant meets outside the happy path — the upload drops, another tab changes the card, a double
 * press on the publish confirmation, logout and login, cancelling, a PDF with no products — and
 * managing a published imported product from «عروضي» with the existing edit page. 390 for the
 * conversation, 1440 for the edit page.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const base = process.env.PDF_WEB_BASE;
const report = { checks: [], pageErrors: [], consoleErrors: [], approvePosts: 0, alerts: [] };
const check = (name) => report.checks.push(name);
const cards = (page) => page.getByTestId("catalog-import-card");
const composerAlert = (page) => page.locator('.dinar-chat-dock [role="alert"]');
async function idle(page, card) {
  await page.waitForFunction((el) => el && el.getAttribute("data-revision") !== null && el.getAttribute("aria-busy") !== "true", await card.elementHandle());
}
async function attachAndSend(page, name, file) {
  const input = page.locator('form[aria-label="إرسال رسالة"] input[type="file"]');
  await page.waitForLoadState("networkidle").catch(() => undefined);
  // The composer can re-mount once while lazy parts of the page load; a selection made into the
  // replaced input is lost, so the attach is retried (a person cannot pick a file that fast).
  for (let attempt = 0; ; attempt++) {
    await input.waitFor({ state: "attached" });
    await input.setInputFiles([{ name, mimeType: "application/pdf", buffer: readFileSync(file) }]);
    try {
      await page.getByTestId("composer-pdf-preview").waitFor({ timeout: 5_000 });
      break;
    } catch (error) {
      if (attempt >= 2) throw error;
    }
  }
  await page.getByTestId("button-send-ai-message").click();
}
async function fits(page, locator, width) {
  const box = await locator.boundingBox();
  assert.ok(box && box.x >= -0.5 && box.x + box.width <= width + 0.5, `fits ${width}: ${JSON.stringify(box)}`);
  assert.equal(await locator.evaluate((el) => el.scrollWidth - el.clientWidth), 0, `no horizontal scroll at ${width}`);
}

let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH ?? process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const context = await browser.newContext({ baseURL: base, viewport: { width: 390, height: 900 }, locale: "ar", reducedMotion: "reduce", deviceScaleFactor: 1 });
  const cookie = process.env.PDF_COOKIE;
  const split = cookie.indexOf("=");
  await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), domain: new URL(base).hostname, path: "/", httpOnly: true, sameSite: "Lax" }]);
  await context.route("https://fonts.googleapis.com/**", (r) => r.fulfill({ status: 200, contentType: "text/css", body: "/* isolated */" }));
  await context.route("https://fonts.gstatic.com/**", (r) => r.fulfill({ status: 200, body: "" }));
  context.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/catalog-imports\/[^/]+\/events$/.test(new URL(request.url()).pathname) && (request.postData() ?? "").includes('"APPROVE"')) report.approvePosts++;
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => report.pageErrors.push(e.message));
  page.on("console", (m) => {
    // The dropped upload is a network error the page reports on purpose.
    if (m.type() === "error" && !/Failed to load resource|ERR_FAILED/.test(m.text())) report.consoleErrors.push(m.text());
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });

  // E1 — the upload drops: an honest error, the PDF stays attached, sending again works; while it is
  // read the merchant sees that the file was received.
  let dropped = false;
  await page.route("**/api/catalog-imports?*", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    if (!dropped) {
      dropped = true;
      return route.abort("failed");
    }
    await new Promise((resolve) => setTimeout(resolve, 900));
    return route.continue();
  });
  await attachAndSend(page, "منيو المطعم.pdf", process.env.PDF_FILE);
  await composerAlert(page).waitFor();
  report.alerts.push(await composerAlert(page).innerText());
  assert.equal(await cards(page).count(), 0, "no card after a failed upload");
  assert.equal(await page.getByTestId("composer-pdf-preview").count(), 1, "the PDF is still attached");
  await page.getByTestId("button-send-ai-message").click();
  await page.getByTestId("status-pdf-uploading").waitFor();
  assert.match(await page.getByTestId("status-pdf-uploading").innerText(), /استلمتُ «منيو المطعم.pdf»/);
  await cards(page).first().waitFor({ timeout: 60_000 });
  const card = cards(page).first();
  await idle(page, card);
  await page.unroute("**/api/catalog-imports?*");
  await fits(page, card, 390);
  check("E1 dropped upload → honest error, retry, visible receipt");

  // E2 — another tab removes a product: this card's next action is refused as stale and reloads.
  const revision = Number(await card.getAttribute("data-revision"));
  const ids = await card.locator('[data-testid="catalog-import-item"]').evaluateAll((els) => els.map((el) => el.getAttribute("data-item-id")));
  const otherTab = await context.newPage();
  await otherTab.goto("/", { waitUntil: "domcontentloaded" });
  const importOf = await page.evaluate(async (itemId) => {
    // The import id is in the item's image URL (/api/catalog-imports/<id>/items/<item>/image).
    const img = document.querySelector(`[data-item-id="${itemId}"] img`);
    return img ? new URL(img.src).pathname.split("/")[3] : "";
  }, ids[0]);
  assert.ok(importOf, "import id from the page");
  const removedElsewhere = await otherTab.evaluate(async ({ importOf, itemId, revision }) => {
    const r = await fetch(`/api/catalog-imports/${importOf}/events`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "REMOVE", itemId, revision }) });
    return r.status;
  }, { importOf, itemId: ids[1], revision });
  assert.equal(removedElsewhere, 200);
  await otherTab.close();
  await card.locator(`[data-item-id="${ids[2]}"]`).getByRole("button", { name: "احذف" }).click();
  await card.locator('[role="alert"]').waitFor();
  report.alerts.push(await card.locator('[role="alert"]').innerText());
  assert.match(await card.locator('[role="alert"]').innerText(), /تغيّرت المراجعة/);
  await page.waitForFunction((rev) => Number(document.querySelector('[data-testid="catalog-import-card"]').getAttribute("data-revision")) > rev, revision);
  assert.equal(await card.locator(`[data-item-id="${ids[1]}"]`).getAttribute("data-state"), "REMOVED", "the other tab's change is shown");
  assert.equal(await card.locator(`[data-item-id="${ids[2]}"]`).getAttribute("data-state"), "PENDING", "the stale tap changed nothing");
  check("E2 stale card refused and reloaded");

  // E3 — the merchant sets the publication data; a double press on the confirmation sends one approval.
  await idle(page, card);
  await card.getByTestId("catalog-import-settings-category").selectOption("other");
  await card.getByTestId("catalog-import-settings-area").fill("خلدا");
  await card.getByTestId("catalog-import-settings-fulfilment").selectOption("PICKUP");
  await card.getByTestId("catalog-import-settings-apply").click();
  await idle(page, card);
  const publish = card.getByTestId("catalog-import-publish-selected");
  await page.waitForFunction((el) => !el.disabled, await publish.elementHandle());
  await publish.dblclick();
  const confirm = card.getByTestId("catalog-import-publish-confirm");
  await confirm.waitFor();
  await card.getByTestId("catalog-import-share-phone").check();
  assert.equal(report.approvePosts, 0, "a double press on «انشر» only asks");
  await confirm.dblclick();
  await card.getByTestId("catalog-import-report").waitFor();
  await idle(page, card);
  assert.equal(report.approvePosts, 1, "one approval request");
  report.reportLine = await card.getByTestId("catalog-import-report").innerText();
  check("E3 double press → one publication");

  // E4 — logout and login: the card and its published state come back from the server.
  const savedBefore = await card.locator('[data-state="PUBLISHED"]').count();
  assert.ok(savedBefore >= 1);
  assert.equal(await page.evaluate(async () => (await fetch("/api/auth/logout", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: "{}" })).status), 200);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(800);
  assert.equal(await cards(page).count(), 0, "nothing of the import is shown after logout");
  const login = await page.evaluate(async ({ phone, password }) => (await fetch("/api/auth/login", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ phoneCountryCode: "+965", phoneNumber: phone, password }) })).status, { phone: process.env.PDF_PHONE, password: process.env.PDF_PASSWORD });
  assert.equal(login, 200);
  await page.reload({ waitUntil: "domcontentloaded" });
  const history = page.getByRole("button", { name: /منيو المطعم|📄/ }).first();
  if (!(await cards(page).first().isVisible().catch(() => false)) && (await history.count())) await history.click();
  await cards(page).first().waitFor({ timeout: 60_000 });
  await idle(page, cards(page).first());
  assert.equal(await cards(page).first().locator('[data-state="PUBLISHED"]').count(), savedBefore, "published state survives logout/login");
  check("E4 logout/login");

  // E5 — a PDF with no products: an honest message, no card, nothing stored.
  const before = await cards(page).count();
  await attachAndSend(page, "notes.pdf", process.env.PDF_EMPTY);
  await composerAlert(page).waitFor();
  const empty = await composerAlert(page).innerText();
  report.alerts.push(empty);
  assert.match(empty, /لم أجد فيه منتجات/);
  assert.equal(await cards(page).count(), before);
  check("E5 no products → honest message");

  // E6 — cancelling asks first, then closes the review.
  await page.locator('form[aria-label="إرسال رسالة"] input[type="file"]').setInputFiles([]);
  await attachAndSend(page, "صور.pdf", process.env.PDF_SECOND);
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="catalog-import-card"]').length > n, before);
  const second = cards(page).last();
  await idle(page, second);
  await second.getByTestId("catalog-import-discard").click();
  await second.getByTestId("catalog-import-discard-confirm").waitFor();
  assert.equal(await second.getByTestId("catalog-import-status").count(), 0, "one tap does not discard");
  await second.getByTestId("catalog-import-discard-confirm").click();
  await second.getByTestId("catalog-import-status").waitFor();
  assert.match(await second.getByTestId("catalog-import-status").innerText(), /أُلغي الاستيراد/);
  assert.equal(await second.getByTestId("catalog-import-publish-selected").count(), 0, "no actions on a cancelled import");
  check("E6 cancel with confirmation");

  // E7 — 1440: «عروضي» lists the published imported product; the existing edit page changes it.
  await page.setViewportSize({ width: 1440, height: 1000 });
  const listingId = await page.evaluate(async () => {
    const own = await (await fetch("/api/listings?own=true", { credentials: "include" })).json();
    return own.find((row) => row.status === "PUBLISHED" && row.title === "برغر كلاسيك")?.id ?? own.find((row) => row.status === "PUBLISHED")?.id;
  });
  assert.ok(listingId, "a published imported product");
  report.listingId = listingId;
  await page.goto("/seller/offers", { waitUntil: "domcontentloaded" });
  await page.getByTestId(`chat-edit-listing-${listingId}`).click();
  const description = page.getByTestId("input-listing-description");
  await description.waitFor();
  assert.equal(await page.getByTestId("status-edit-listing-draft").count(), 0, "it is not a draft");
  await description.fill("برغر لحم بقري مشوي مع خس وطماطم وصوص البيت");
  // Published without a phone: the form shows «محادثة جاسم فقط»; the merchant confirms it.
  await page.getByTestId("button-contact-chat-only").click();
  const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && new URL(r.url()).pathname === `/api/listings/${listingId}`, { timeout: 30_000 });
  await page.getByTestId("button-save-listing").click();
  const response = await saved;
  report.editStatus = response.status();
  if (response.status() >= 300) throw new Error(`edit failed: ${response.status()} ${(await response.text()).slice(0, 300)}`);
  await page.getByText("تم حفظ التعديلات").first().waitFor();
  const after = await page.evaluate(async (id) => await (await fetch(`/api/listings/${id}`, { credentials: "include" })).json(), listingId);
  assert.equal(after.status, "PUBLISHED");
  assert.match(after.description, /صوص البيت/);
  check("E7 published imported product edited from «عروضي» at 1440");
} catch (error) {
  report.failure = String(error?.stack ?? error).slice(0, 2000);
  try {
    const page = browser?.contexts()[0]?.pages()[0];
    if (page) {
      report.alerts.push(...(await page.locator('[role="alert"]').allInnerTexts()));
      report.invalid = await page.locator('[aria-invalid="true"], .text-destructive').evaluateAll((els) => els.map((el) => `${el.getAttribute("data-testid") ?? el.tagName}: ${el.textContent?.slice(0, 80)}`));
      report.url = page.url();
      await page.screenshot({ path: process.env.PDF_FAIL_SHOT ?? `${process.env.PDF_RESULT}.png` });
    }
  } catch {}
} finally {
  await browser?.close();
  writeFileSync(process.env.PDF_RESULT, JSON.stringify(report));
}
