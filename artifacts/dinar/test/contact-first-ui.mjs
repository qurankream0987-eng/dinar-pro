import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { createRecorder, openUser } from "./sc-ui-session.mjs";

/**
 * Contact-first release in the real DINAR UI, as a signed-in buyer:
 *   1. search the offer in the conversation; the result offers «تواصل مع البائع», not a cart;
 *   2. contacting the seller shows the offer card with its photo carousel (main photo first, next /
 *      thumbnails, position) and the seller's consented numbers as tel: links;
 *   3. the offer page's «تواصل مع البائع» shows the same numbers as tel: links;
 *   4. «تأكيدات البيع» lists the buyer's own question; «نعم» records the buyer's answer only;
 *   5. an English request («contact the seller») keeps the same card and links.
 * Measured at 320, 390, 768 and 1440 px (RTL, no horizontal scroll, named touch targets).
 * The fixture photo host is served locally (1×1 PNG); nothing leaves the machine.
 */
const env = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
};
const webBase = env("CF_WEB_BASE");
const apiOrigin = env("CF_API_ORIGIN");
const resultPath = env("CF_UI_RESULT_PATH");
const shots = env("CF_SCREENSHOT_DIR");
const title = env("CF_TITLE");
const listingId = env("CF_LISTING_ID");
const sellerPhone = env("CF_SELLER_PHONE");
const extraPhone = env("CF_EXTRA_PHONE");
const recorder = createRecorder(webBase, apiOrigin);
const outcome = { steps: [] };
const WIDTHS = [320, 390, 768, 1440];
let failure;
let browser;
let currentPage;

try {
  // The isolated suite runner hands the browser over as CHROMIUM_PATH (with its host map); a direct run may set DINAR_CHROMIUM.
  browser = await chromium.launch({ executablePath: process.env.DINAR_CHROMIUM || process.env.CHROMIUM_PATH || undefined });
  const buyer = await openUser(browser, { webBase, apiOrigin, cookie: env("CF_BUYER_COOKIE"), label: "buyer", recorder });
  const page = buyer.page;
  currentPage = page;
  recorder.allowedHosts.add("images.example.test");
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await buyer.context.route("https://images.example.test/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  await buyer.newConversation();

  // 1. Search: the result's action is contacting the seller; no cart button.
  const results = await buyer.say(`أبي ${title}`);
  const contactButton = results.locator(`[data-testid="button-contact-seller-${listingId}"]`).first();
  await contactButton.waitFor({ timeout: 30_000 });
  assert.equal(await results.locator('[data-testid^="button-add-to-cart"]').count(), 0, "no cart in the contact-first release");
  assert.equal(await page.locator('[data-testid="link-cart"], [data-testid="sidebar-cart"], [data-testid="footer-cart"]').count(), 0, "no cart link in the header or sidebar");
  // G-16: orders exist only in CHECKOUT mode; the navigation offers no «طلباتي».
  assert.equal(await page.locator('nav a[href="/orders"]').count(), 0, "no «طلباتي» in the contact-first navigation");
  outcome.steps.push("search: «تواصل مع البائع» offered, no cart");

  // 2. Contact from the result: the offer card with carousel and tel: links.
  const contactReply = await buyer.click(contactButton);
  const card = contactReply.locator('[data-testid^="seller-contact-"]').first();
  await card.waitFor({ timeout: 30_000 });
  const tel = card.locator(`a[href="tel:${sellerPhone}"]`).first();
  await tel.waitFor();
  assert.ok(await card.locator(`a[href="tel:${extraPhone}"]`).count() > 0, "the extra consented number is a tel: link too");
  const main = card.locator('[data-testid="surface-gallery-main"]');
  await main.waitFor();
  assert.match(await main.getAttribute("src"), /vacuum-main/, "the seller's main photo first");
  assert.ok(await main.evaluate((img) => img.complete && img.naturalWidth > 0), "the photo is loaded");
  const position = card.locator('[data-testid="surface-gallery-position"]');
  assert.equal((await position.innerText()).replace(/\s+/g, ""), "1/3");
  await card.locator('[data-testid="surface-gallery-next"]').click();
  assert.match(await main.getAttribute("src"), /vacuum-side/, "next keeps the seller's order");
  assert.equal((await position.innerText()).replace(/\s+/g, ""), "2/3");
  await card.locator('[data-testid="surface-gallery-thumb-3"]').click();
  assert.match(await main.getAttribute("src"), /vacuum-box/);
  assert.match(await card.innerText(), /65\.000 JOD|65 JOD/u, "the declared price");
  outcome.steps.push("contact card: carousel (1/3 → 2/3 → 3), two tel: links, declared price");

  // 2b. «نسخ الرقم» beside each tel: link copies exactly that consented number (E.164).
  await buyer.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(webBase).origin });
  const copyFor = async (scope, phone) => {
    const link = scope.locator(`a[href="tel:${phone}"]`).first();
    const id = await link.getAttribute("data-testid");
    assert.ok(id, `the tel: link for ${phone} has a test id`);
    const copy = scope.locator(`[data-testid="${id}-copy"]`).first();
    await copy.waitFor();
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await copy.click();
    await scope.locator(`[data-testid="${id}-copy"][data-state="copied"]`).first().waitFor({ timeout: 5_000 });
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), phone, `copied ${phone}`);
  };
  await copyFor(card, sellerPhone);
  await copyFor(card, extraPhone);
  recorder.checks.push("conversation contact card: «نسخ الرقم» copies each consented number");
  outcome.steps.push("contact card: copy number works for both numbers");
  for (const width of WIDTHS) {
    await buyer.widths("seller contact card", card, [width]);
    await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${shots}/contact-card-${width}.png` });
    const box = await tel.boundingBox();
    assert.ok(box && box.height >= 32 && box.x >= 0 && box.x + box.width <= width + 0.5, `tel link inside viewport at ${width}: ${JSON.stringify(box)}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });

  // 3. The offer's details: the app is conversation-only (a direct /listings/:id link returns to the
  //    conversation), so the offer page is the details panel opened from the result card. Its
  //    «تواصل مع البائع» reveals the same numbers as tel: links.
  await buyer.newConversation();
  const again = await buyer.say(`أبي ${title}`);
  await again.locator(`[data-testid="button-open-result-${listingId}"]`).first().click();
  const reveal = page.getByTestId("button-contact-seller").last();
  await reveal.waitFor({ timeout: 30_000 });
  assert.equal(await page.getByText("أضف للسلة").count(), 0, "no cart on the offer page");
  await reveal.click();
  const pageCard = page.getByTestId("contact-seller-card").last();
  await pageCard.waitFor({ timeout: 30_000 });
  assert.equal(await pageCard.getByTestId("contact-seller-phone-1").getAttribute("href"), `tel:${sellerPhone}`);
  assert.ok(await pageCard.locator(`a[href="tel:${extraPhone}"]`).count() > 0);
  await copyFor(pageCard, sellerPhone);
  recorder.checks.push("offer page contact card: «نسخ الرقم» copies the consented number");
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
    await pageCard.scrollIntoViewIfNeeded();
    const overflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
    if (overflow > 0) recorder.horizontalOverflow += 1;
    assert.ok(overflow <= 0, `offer page ${width}px: horizontal overflow ${overflow}`);
    await page.screenshot({ path: `${shots}/offer-page-${width}.png` });
    recorder.checks.push(`offer page ${width}px: contact card inside the viewport`);
  }
  outcome.steps.push("offer page: contact card with tel: links");
  await page.setViewportSize({ width: 390, height: 844 });

  // 4. The buyer's own sale question; «نعم» records only the buyer's answer.
  await buyer.newConversation();
  const sales = await buyer.say("تأكيدات البيع");
  const saleCard = sales.locator('[data-testid="sale-confirmation"]').first();
  await saleCard.waitFor({ timeout: 30_000 });
  assert.match(await saleCard.innerText(), new RegExp(title));
  await buyer.widths("sale confirmation", saleCard, WIDTHS);
  const yes = saleCard.locator('[data-testid^="sale-yes-"]').first();
  const answered = await buyer.click(yes);
  assert.match(await answered.innerText(), /بانتظار إجابة البائع|سُجّلت|سجلت/u, "the buyer's answer alone is not «reported by both»");
  outcome.steps.push("sale question: buyer answered «نعم»; awaiting the seller");

  // 5. English request: the same card and tel: links.
  await buyer.newConversation();
  await buyer.say(`find ${title}`);
  const english = await buyer.say("contact the seller of the first");
  const englishCard = english.locator('[data-testid^="seller-contact-"]').first();
  await englishCard.waitFor({ timeout: 30_000 });
  assert.ok(await englishCard.locator(`a[href="tel:${sellerPhone}"]`).count() > 0);
  await buyer.widths("english contact card", englishCard, [320, 1440]);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await englishCard.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${shots}/english-contact-1440.png` });
  outcome.steps.push("english request: contact card with tel: link");
} catch (error) {
  failure = error;
  // What the buyer saw when it failed: a screenshot and the visible text, for the report.
  await currentPage?.screenshot({ path: `${shots}/failure.png`, fullPage: true }).catch(() => undefined);
  outcome.failureView = { url: currentPage?.url(), text: (await currentPage?.locator("body").innerText().catch(() => ""))?.slice(0, 1500) };
} finally {
  outcome.recorder = recorder;
  outcome.failure = failure ? String(failure?.stack ?? failure) : null;
  writeFileSync(resultPath, JSON.stringify(outcome, null, 2));
  await browser?.close();
}
if (failure) throw failure;
