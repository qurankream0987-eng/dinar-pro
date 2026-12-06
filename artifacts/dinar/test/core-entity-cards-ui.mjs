import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { createRecorder, openUser } from "./sc-ui-session.mjs";

/**
 * Core readiness in the real DINAR UI: a buyer types «أبي عيادة أسنان في عمان» in the
 * conversation; the server answers with the entity card it built from published records; the
 * page shows the clinic, its declared prices and its published phone as a tel: link. Then a
 * restaurant request («أبي مطعم مشاوي») and an English request. Each card is measured at 320,
 * 390, 768 and 1440 px (RTL, no horizontal scroll, nothing clipped, named touch targets).
 */
const env = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
};
const webBase = env("CE_WEB_BASE");
const apiOrigin = env("CE_API_ORIGIN");
const resultPath = env("CE_UI_RESULT_PATH");
const shots = env("CE_SCREENSHOT_DIR");
const recorder = createRecorder(webBase, apiOrigin);
const outcome = { cards: [] };
let failure;
let browser;

try {
  browser = await chromium.launch({ executablePath: process.env.DINAR_CHROMIUM || undefined });
  const buyer = await openUser(browser, { webBase, apiOrigin, cookie: env("CE_BUYER_COOKIE"), label: "buyer", recorder });
  const page = buyer.page;
  // Contact-first release: every card has a real photo. The fixture photo host is served locally
  // (a 1×1 PNG), so nothing leaves the machine and the gallery shows a loaded image.
  recorder.allowedHosts.add("images.example.test");
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await page.context().route("https://images.example.test/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  await buyer.newConversation();

  // 1. Clinic: the published phone is a real tel: link and a visible fact.
  const clinicReply = await buyer.say("أبي عيادة أسنان في عمان");
  const clinicCard = clinicReply.locator('[data-testid="entity-directory"], [data-testid^="entity-card-"]').first();
  await clinicCard.waitFor({ timeout: 30_000 });
  const call = clinicReply.locator('a[href="tel:+962791234567"]').first();
  await call.waitFor();
  assert.match(await call.innerText(), /\+962 7 9123 4567/);
  assert.equal(await call.locator("bdi").getAttribute("dir"), "ltr");
  assert.equal(await clinicReply.locator('a[href^="tel:"]', { hasText: "8111" }).count(), 0, "a private number never shows");
  const clinicPhoto = clinicCard.locator("img").first();
  await clinicPhoto.waitFor({ timeout: 10_000 });
  assert.ok(await clinicPhoto.evaluate((img) => img.complete && img.naturalWidth > 0), "the card's real photo is loaded");
  const clinicText = await clinicCard.innerText();
  assert.match(clinicText, /عيادة الابتسامة لطب الأسنان/);
  assert.match(clinicText, /\d+\.000 JOD/);
  outcome.cards.push({ request: "أبي عيادة أسنان في عمان", tel: await call.getAttribute("href"), text: clinicText.replace(/\s+/g, " ").slice(0, 300) });
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
    await buyer.widths("clinic card", clinicCard, [width]);
    await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
    await clinicCard.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${shots}/clinic-${width}.png`, fullPage: false });
    const box = await call.boundingBox();
    assert.ok(box && box.height >= 32 && box.x >= 0 && box.x + box.width <= width + 0.5, `call link inside viewport at ${width}: ${JSON.stringify(box)}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });

  // 2. Restaurant: menu with declared prices and its own published number.
  const restaurantReply = await buyer.say("أبي مطعم مشاوي");
  const restaurantCard = restaurantReply.locator('[data-testid^="entity-card-"], [data-testid="entity-directory"]').first();
  await restaurantCard.waitFor({ timeout: 30_000 });
  const restaurantText = await restaurantCard.innerText();
  assert.match(restaurantText, /مطعم الياسمين/);
  assert.match(restaurantText, /قائمة الطعام/);
  assert.equal(await restaurantReply.locator('a[href="tel:+962790001111"]').count() > 0, true, "the restaurant's consented number is a tel: link");
  assert.equal(await restaurantReply.getByText("هذه الخدمة غير متاحة حاليًا").count(), 0, "no generic unavailable notice under a directory answer");
  assert.equal(await clinicReply.getByText("هذه الخدمة غير متاحة حاليًا").count(), 0);
  outcome.cards.push({ request: "أبي مطعم مشاوي", tel: "tel:+962790001111", text: restaurantText.replace(/\s+/g, " ").slice(0, 300) });
  await buyer.widths("restaurant card", restaurantCard, [320, 390, 768, 1440]);
  await restaurantCard.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${shots}/restaurant-390.png` });

  // 3. English request: English card labels inside the Arabic (RTL) shell.
  const englishReply = await buyer.say("find a dentist");
  const englishCard = englishReply.locator('[data-testid^="entity-card-"], [data-testid="entity-directory"]').first();
  await englishCard.waitFor({ timeout: 30_000 });
  const englishText = await englishCard.innerText();
  assert.match(englishText, /Call|View page|Services/);
  outcome.cards.push({ request: "find a dentist", text: englishText.replace(/\s+/g, " ").slice(0, 300) });
  await buyer.widths("english card", englishCard, [320, 1440]);
  await englishCard.scrollIntoViewIfNeeded();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: `${shots}/english-1440.png` });

  // 4. The page link opens the business's DINAR page.
  await page.setViewportSize({ width: 390, height: 844 });
  const profile = clinicReply.locator('a[href^="/business/"]').first();
  const href = await profile.getAttribute("href");
  await page.goto(href);
  await page.getByText("عيادة الابتسامة لطب الأسنان").first().waitFor({ timeout: 30_000 });
  outcome.profilePage = href;
} catch (error) {
  failure = error;
} finally {
  outcome.recorder = recorder;
  outcome.failure = failure ? String(failure?.stack ?? failure) : null;
  writeFileSync(resultPath, JSON.stringify(outcome, null, 2));
  await browser?.close();
}
if (failure) throw failure;
