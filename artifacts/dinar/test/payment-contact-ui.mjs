import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { createRecorder, openUser } from "./sc-ui-session.mjs";

/**
 * JassimAI 1.0 «الدفع والتواصل مع البائع» in the real UI, as a signed-in buyer (Arabic, RTL):
 *   1. search the declared offer; contacting the seller in the conversation shows the seller's
 *      declared methods and shared CliQ note, a tel: link and «نسخ الرقم»;
 *   2. the offer page shows the section: declared methods, shared note, call + copy, and that the
 *      payment happens outside Jassim;
 *   3. an offer whose seller declared nothing says «لم يحدد البائع طريقة الدفع — اتفق معه مباشرة»;
 *   4. nothing anywhere says the payment happened, Jassim received money, the deal is guaranteed,
 *      an in-app card payment exists, or the number is verified.
 * Measured at 390 and 1440 px (no horizontal scroll, tel: link inside the viewport).
 */
const env = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
};
const webBase = env("PC_WEB_BASE");
const apiOrigin = env("PC_API_ORIGIN");
const resultPath = env("PC_UI_RESULT_PATH");
const shots = env("PC_SCREENSHOT_DIR");
const declaredTitle = env("PC_DECLARED_TITLE");
const declaredId = env("PC_DECLARED_ID");
const plainTitle = env("PC_PLAIN_TITLE");
const plainId = env("PC_PLAIN_ID");
const sellerPhone = env("PC_SELLER_PHONE");
const recorder = createRecorder(webBase, apiOrigin);
const outcome = { steps: [] };
const WIDTHS = [390, 1440];
const FORBIDDEN = /فيزا داخل جاسم|ادفع (?:عبر|داخل) جاسم|تم الدفع|تم استلام (?:المبلغ|الدفع)|استلم جاسم|جاسم يضمن|رقم موثق|رقم موثّق|رقم متحقق منه|نشاط موثّق/u;
let failure;
let browser;
let currentPage;

try {
  browser = await chromium.launch({ executablePath: process.env.DINAR_CHROMIUM || undefined });
  const buyer = await openUser(browser, { webBase, apiOrigin, cookie: env("PC_BUYER_COOKIE"), label: "buyer", recorder });
  const page = buyer.page;
  currentPage = page;
  await buyer.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(webBase).origin });
  // 1. Conversation: search, contact the seller, the card carries the declared methods.
  await buyer.newConversation();
  assert.equal(await page.evaluate(() => document.documentElement.dir), "rtl", "Arabic RTL");
  const results = await buyer.say(`أبي ${declaredTitle}`);
  const contactButton = results.locator(`[data-testid="button-contact-seller-${declaredId}"]`).first();
  await contactButton.waitFor({ timeout: 30_000 });
  const contactReply = await buyer.click(contactButton);
  const card = contactReply.locator('[data-testid^="seller-contact-"]').first();
  await card.waitFor({ timeout: 30_000 });
  const payment = card.locator('[data-testid="contact-payment-methods"]').first();
  await payment.waitFor();
  const paymentText = await payment.innerText();
  assert.match(paymentText, /الدفع والتواصل مع البائع/u);
  assert.match(paymentText, /كليك \(CliQ\)/u);
  assert.match(paymentText, /نقدًا عند اللقاء/u);
  assert.match(paymentText, /AHMAD22/u, "the CliQ alias the seller chose to share");
  assert.match(paymentText, /خارج جاسم/u);
  const tel = card.locator(`a[href="tel:${sellerPhone}"]`).first();
  await tel.waitFor();
  const telId = await tel.getAttribute("data-testid");
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await card.locator(`[data-testid="${telId}-copy"]`).first().click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), sellerPhone, "copy number");
  assert.doesNotMatch(await card.innerText(), FORBIDDEN);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
    await card.scrollIntoViewIfNeeded();
    const box = await tel.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 0.5, `tel link inside viewport at ${width}`);
    const overflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
    if (overflow > 0) recorder.horizontalOverflow += 1;
    await page.screenshot({ path: `${shots}/chat-contact-card-${width}.png` });
    recorder.checks.push(`chat contact card ${width}px: declared methods, note, tel:, copy`);
  }
  outcome.steps.push("chat: contact card shows declared methods, shared note, tel: and copy");
  await page.setViewportSize({ width: 390, height: 844 });

  // 2. Offer page section.
  const openOffer = async (title, id) => {
    await buyer.newConversation();
    const found = await buyer.say(`أبي ${title}`);
    await found.locator(`[data-testid="button-open-result-${id}"]`).first().click();
    const section = page.getByTestId("payment-contact-section").last();
    await section.waitFor({ timeout: 30_000 });
    return section;
  };
  const section = await openOffer(declaredTitle, declaredId);
  assert.match(await section.innerText(), /الدفع والتواصل مع البائع/u);
  const list = section.getByTestId("payment-methods-list");
  assert.match(await list.innerText(), /كليك \(CliQ\)/u);
  assert.match(await list.innerText(), /نقدًا عند اللقاء/u);
  assert.match(await section.getByTestId("payment-seller-note").innerText(), /AHMAD22/u);
  await section.getByTestId("button-contact-seller").click();
  const pageCard = section.getByTestId("contact-seller-card");
  await pageCard.waitFor({ timeout: 30_000 });
  assert.equal(await pageCard.getByTestId("contact-seller-phone-1").getAttribute("href"), `tel:${sellerPhone}`);
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await pageCard.getByTestId("contact-seller-phone-1-copy").click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), sellerPhone);
  assert.match(await section.getByTestId("payment-outside-jassim").innerText(), /خارج جاسم/u);
  assert.doesNotMatch(await section.innerText(), FORBIDDEN);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
    await section.scrollIntoViewIfNeeded();
    const overflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
    if (overflow > 0) recorder.horizontalOverflow += 1;
    assert.ok(overflow <= 0, `offer page ${width}px: horizontal overflow ${overflow}`);
    const box = await pageCard.getByTestId("contact-seller-phone-1").boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 0.5, `offer tel link inside viewport at ${width}`);
    await page.screenshot({ path: `${shots}/offer-payment-contact-${width}.png` });
    recorder.checks.push(`offer page ${width}px: «الدفع والتواصل مع البائع» with call and copy`);
  }
  outcome.steps.push("offer page: section with declared methods, note, call and copy");
  await page.setViewportSize({ width: 390, height: 844 });

  // 3. Nothing declared: nothing invented.
  const plain = await openOffer(plainTitle, plainId);
  assert.equal(await plain.getByTestId("payment-methods-undeclared").innerText(), "لم يحدد البائع طريقة الدفع — اتفق معه مباشرة");
  assert.equal(await plain.getByTestId("payment-methods-list").count(), 0);
  assert.doesNotMatch(await plain.innerText(), FORBIDDEN);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
    await plain.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${shots}/offer-undeclared-${width}.png` });
  }
  recorder.checks.push("undeclared offer: owner wording, no invented method");
  outcome.steps.push("undeclared offer: «لم يحدد البائع طريقة الدفع — اتفق معه مباشرة»");
  assert.doesNotMatch(await page.locator("body").innerText(), FORBIDDEN);
} catch (error) {
  failure = error;
  await currentPage?.screenshot({ path: `${shots}/failure.png`, fullPage: true }).catch(() => undefined);
  outcome.failureView = { url: currentPage?.url(), text: (await currentPage?.locator("body").innerText().catch(() => ""))?.slice(0, 1500) };
} finally {
  outcome.recorder = recorder;
  outcome.failure = failure ? String(failure?.stack ?? failure) : null;
  writeFileSync(resultPath, JSON.stringify(outcome, null, 2));
  await browser?.close();
}
if (failure) throw failure;
