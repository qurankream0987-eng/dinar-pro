import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { createRecorder, openUser } from "./sc-ui-session.mjs";

/**
 * A buyer, a seller and an independent driver finish two direct orders in the real UI:
 *   1. a delivered listing paid in cash: «شراء», the order card, the seller accepts from the strip and
 *      picks the driver, the driver accepts, sets off and enters the buyer's code, the seller confirms;
 *   2. a collected listing: the saved details need no typing, and the buyer brings a driver themself.
 */
const env = process.env;
const webBase = env.OD_WEB_BASE;
const apiOrigin = env.OD_API_ORIGIN;
const recorder = createRecorder(webBase, apiOrigin);
const steps = [];
let failure = null;
let browser;
const pages = {};

try {
  browser = await chromium.launch({ executablePath: env.DINAR_CHROMIUM || env.CHROMIUM_PATH || undefined });
  const open = async (label, cookie) => {
    const user = await openUser(browser, { webBase, apiOrigin, cookie, label, recorder });
    pages[label] = user.page;
    return user;
  };
  const buyer = await open("buyer", env.OD_BUYER);
  const seller = await open("seller", env.OD_SELLER);
  const driver = await open("driver", env.OD_DRIVER);
  const shot = (user, name) => user.page.screenshot({ path: `${env.OD_SHOTS}/${name}.png` });
  const tap = async (user, id) => {
    const target = user.page.getByTestId(id).last();
    await target.waitFor({ timeout: 30_000 });
    await target.click();
  };
  const see = (user, text) => user.page.getByText(text).last().waitFor({ timeout: 30_000 });
  const home = async (user) => {
    await user.page.goto("/", { waitUntil: "domcontentloaded" });
    await user.page.getByTestId("input-ai-composer").waitFor({ timeout: 60_000 });
  };
  const code = async () => {
    await buyer.page.getByTestId("text-handover-code").last().waitFor({ timeout: 30_000 });
    return (await buyer.page.getByTestId("text-handover-code").last().innerText()).replace(/\D/g, "");
  };
  /** The driver's own side, start to finish. */
  const carry = async (name) => {
    if (name === "3-delivered") {
      // The notice opens the deliveries themselves.
      await driver.page.goto("/ai?openSurface=deliveries");
    } else {
      await home(driver);
      await tap(driver, "delivery-jobs-open");
    }
    const job = driver.page.getByTestId("delivery-job").last();
    await job.waitFor();
    assert.doesNotMatch(await job.innerText(), /شارع الاختبار/u, "no address before accepting");
    await driver.widths(`${name}: request`, job, [320, 390]);
    await shot(driver, `${name}-driver-request`);
    await tap(driver, "delivery-job-accept");
    await see(driver, /شارع الاختبار/u);
    await shot(driver, `${name}-driver-accepted`);
    await tap(driver, "delivery-job-way");
    await driver.page.getByTestId("delivery-job-way").waitFor({ state: "detached" });
    assert.match(await driver.page.getByTestId("delivery-job-status").last().innerText(), /في الطريق إلى المشتري/u);
    await shot(driver, `${name}-driver-on-the-way`);
    await driver.page.getByTestId("delivery-job-code").last().fill(await code());
    await tap(driver, "delivery-job-done");
    await see(driver, "لا توجد طلبات توصيل الآن.");
    await see(driver, /تم التسليم: «/u);
  };

  // 1. Delivered, cash.
  await buyer.newConversation();
  await buyer.say(`ابحث عن طرد هدايا ${env.OD_TOKEN}`);
  await buyer.say("اشتري الأول");
  await buyer.page.getByTestId("direct-order-city").last().fill("عمان");
  await buyer.page.getByTestId("direct-order-area").last().fill("الجبيهة");
  await buyer.page.getByTestId("direct-order-details").last().fill("شارع الاختبار 5");
  await buyer.page.getByTestId("direct-order-phone").last().fill("0790000555");
  await buyer.page.getByTestId("direct-order-remember").last().click();
  await shot(buyer, "1-buyer-form");
  await tap(buyer, "direct-order-submit");
  await see(buyer, /بانتظار (?:قبول )?البائع/u);
  // Another conversation and back, without loading the page: the card still shows the order it sent.
  const history = async (target) => {
    const row = buyer.page.locator(target).first();
    if (!(await row.isVisible())) await buyer.page.locator('[data-testid="button-toggle-conversation-history"]:visible').first().click();
    await row.waitFor({ state: "visible" });
    await row.click();
  };
  const [{ id: conversation }] = await buyer.page.evaluate(async () => (await fetch("/api/ai/conversations")).json());
  await history('[data-testid="button-new-conversation"]:visible');
  await buyer.page.getByTestId("direct-order-card").waitFor({ state: "detached" });
  await history(`[data-testid="conversation-${conversation}"]:visible`);
  await buyer.page.getByTestId("direct-order-card").last().waitFor({ timeout: 30_000 });
  assert.equal(await buyer.page.getByTestId("direct-order-submit").count(), 0, "no empty form that could send it twice");
  steps.push("buyer ordered");
  await home(seller);
  await tap(seller, "new-order-open");
  await tap(seller, "direct-order-accept");
  // Jassim suggests the driver with a known fee by itself; one tap asks him.
  const suggested = seller.page.getByTestId("order-carrier-suggested").last();
  await suggested.waitFor({ timeout: 30_000 });
  assert.match(await suggested.innerText(), /يقترح جاسم: سائق التوصيل/u);
  await seller.widths("a suggested driver", seller.page.getByTestId("order-carrier-suggested-send").last(), [320, 390]);
  await shot(seller, "2-seller-carriers");
  await tap(seller, "order-carrier-suggested-send");
  await see(seller, /بانتظار رده/u);
  steps.push("seller accepted and asked a driver");
  await carry("3-delivered");
  steps.push("driver delivered with the code");
  await home(seller);
  await tap(seller, "new-order-open");
  await see(seller, /أكّد عندما يصلك ثمنه/u);
  await seller.page.getByTestId("direct-order-money").last().waitFor({ timeout: 30_000 });
  await seller.page.waitForTimeout(1_500); // the closing panel under it has read the order too
  assert.equal(await seller.page.getByTestId("button-sold-without-code").count(), 0, "one button says the money arrived");
  await shot(seller, "4-seller-confirm");
  // The buyer's notice opens that very order; nothing is sent into the conversation.
  const orderId = await seller.page.evaluate(async () => (await (await fetch("/api/direct-orders/awaiting")).json()).latest.id);
  await buyer.newConversation();
  const sentBefore = await buyer.page.locator('[data-testid^="message-user-"]').count();
  await buyer.page.goto(`/ai?openSurface=orders&orderId=${orderId}`);
  const notice = buyer.page.getByTestId("notice-order-sheet");
  await notice.getByTestId("direct-order-card").waitFor({ timeout: 30_000 });
  assert.match(await notice.innerText(), /طرد هدايا/u);
  assert.equal(await buyer.page.locator('[data-testid^="message-user-"]').count(), sentBefore, "no message was sent");
  await shot(buyer, "4-notice-order");
  await buyer.page.keyboard.press("Escape");
  await notice.waitFor({ state: "detached" });
  await tap(seller, "direct-order-money");
  await see(seller, /اكتمل|تمت الصفقة/u);
  steps.push("seller confirmed the money: completed");

  // 2. Collected; the buyer asks for the driver.
  await buyer.newConversation();
  await buyer.say(`ابحث عن كرسي مكتب ${env.OD_TOKEN}`);
  // After a newer search the first card still sells its own product, in the order form itself.
  await buyer.say(`ابحث عن طقم فناجين ${env.OD_TOKEN}`);
  await buyer.page.getByRole("button", { name: `شراء كرسي مكتب ${env.OD_TOKEN}` }).first().click();
  const sheet = buyer.page.getByRole("dialog").filter({ has: buyer.page.getByTestId("direct-order-submit") });
  await sheet.waitFor({ timeout: 30_000 });
  assert.match(await sheet.innerText(), /كرسي مكتب/u);
  assert.doesNotMatch(await sheet.innerText(), /فناجين/u);
  await shot(buyer, "4-earlier-card");
  await buyer.page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });
  await buyer.say(`ابحث عن كرسي مكتب ${env.OD_TOKEN}`);
  steps.push("an earlier card opens the order of its own product");
  await buyer.say("اشتري الأول");
  await tap(buyer, "direct-order-submit");
  await see(buyer, /بانتظار (?:قبول )?البائع/u);
  await home(seller);
  await tap(seller, "new-order-open");
  await tap(seller, "direct-order-accept");
  await seller.page.getByTestId("direct-order-accept").waitFor({ state: "detached" });
  await buyer.page.reload();
  await see(buyer, /يصلك إلى: عمان، الجبيهة/u);
  await tap(buyer, "carrier-place-change");
  await buyer.page.getByTestId("carrier-details").fill("شارع الاختبار 5");
  await tap(buyer, "carrier-place-next");
  await buyer.page.getByTestId("order-carrier-suggested").last().waitFor({ timeout: 30_000 });
  await shot(buyer, "5-buyer-carriers");
  await tap(buyer, "order-carrier-suggested-send");
  await see(buyer, /بانتظار رده/u);
  await carry("6-collected");
  await home(seller);
  await tap(seller, "new-order-open");
  await see(seller, /أكّد عندما يصلك ثمنه/u);
  await tap(seller, "direct-order-money");
  await see(seller, /اكتمل|تمت الصفقة/u);
  steps.push("a collected order brought by the buyer's driver: completed");

  // 3. A delivery company connected through Connect: it asks for the weight, prices it, and is followed.
  await buyer.newConversation();
  await buyer.say(`ابحث عن طقم فناجين ${env.OD_TOKEN}`);
  await buyer.say("اشتري الأول");
  await tap(buyer, "direct-order-submit");
  await see(buyer, /بانتظار (?:قبول )?البائع/u);
  await home(seller);
  await tap(seller, "new-order-open");
  await tap(seller, "direct-order-accept");
  await tap(seller, "order-carrier-open");
  await seller.page.getByTestId("order-carrier-option").filter({ hasText: "شركة السهم للشحن" }).last().click();
  assert.equal(await seller.page.getByTestId("order-carrier-send").last().isDisabled(), true, "the weight is needed first");
  await seller.page.getByTestId("order-carrier-ask").last().fill("3");
  await tap(seller, "order-carrier-quote-ask");
  await see(seller, /السعر 1\.500 JOD، المدة 40 دقيقة/u);
  await seller.widths("a company's questions", seller.page.getByTestId("order-carrier-send").last(), [320, 390]);
  await shot(seller, "7-company-questions");
  await tap(seller, "order-carrier-send");
  await see(seller, "TRK-77");
  await see(seller, /وصل الطلب إلى الشركة/u);
  await shot(seller, "8-company-tracking");
  steps.push("a connected company priced, received and is followed");

  // 4. Two conversations with one name show when each was used.
  for (let i = 0; i < 2; i += 1) { await buyer.newConversation(); await buyer.say("طلباتي"); }
  const toggle = buyer.page.locator('[data-testid="button-toggle-conversation-history"]:visible').first();
  if (await toggle.isVisible()) await toggle.click();
  const same = buyer.page.locator('[data-testid^="conversation-"]:visible', { hasText: "طلباتي" });
  await same.nth(1).locator("time").waitFor({ timeout: 30_000 });
  assert.equal(await same.locator("time").count(), 2);
  await buyer.page.waitForTimeout(500);
  await shot(buyer, "9-same-names");
  steps.push("conversations with one name are told apart");

  // 5. An order ended by a lower agreed price is sent again from its own card (the server's part is DO-12).
  await buyer.page.route(`**/api/direct-orders/${orderId}`, async (route) => {
    const response = await route.fetch();
    const order = await response.json();
    await route.fulfill({ response, json: { ...order, status: "CANCELLED", closedReason: "اتفقتما على سعر أقل، فأُلغي هذا الطلب لأنه بالسعر السابق.", reorder: { listingId: env.OD_LISTING, price: "8.000" } } });
  });
  await buyer.page.goto(`/ai?openSurface=orders&orderId=${orderId}`);
  await buyer.page.getByTestId("direct-order-reorder").waitFor({ timeout: 30_000 });
  await shot(buyer, "10-reorder");
  await tap(buyer, "direct-order-reorder");
  await buyer.page.getByTestId("notice-order-sheet").getByTestId("direct-order-submit").waitFor({ timeout: 30_000 });
  steps.push("the agreed price is ordered from the ended order");
} catch (error) {
  failure = String(error?.stack ?? error).slice(0, 2000);
  for (const [label, page] of Object.entries(pages)) await page.screenshot({ path: `${env.OD_SHOTS}/failure-${label}.png` }).catch(() => {});
} finally {
  await browser?.close();
  writeFileSync(`${env.OD_SHOTS}/result.json`, JSON.stringify({ steps, failure, said: recorder.steps, checks: recorder.checks, pageErrors: recorder.pageErrors, externalRequests: recorder.externalRequests, modelFallbacks: recorder.modelFallbacks }));
}
process.exit(failure ? 1 : 0);
