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
    await home(driver);
    await tap(driver, "delivery-jobs-open");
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
    await driver.page.getByTestId("delivery-job-code").last().fill(await code());
    await tap(driver, "delivery-job-done");
    await see(driver, "لا توجد طلبات توصيل الآن.");
  };

  // 1. Delivered, cash.
  await buyer.newConversation();
  await buyer.say(`ابحث عن طرد هدايا ${env.OD_TOKEN}`);
  await buyer.say("اشتري الأول");
  await buyer.page.getByTestId("direct-order-city").last().fill("عمان");
  await buyer.page.getByTestId("direct-order-area").last().fill("الجبيهة");
  await buyer.page.getByTestId("direct-order-details").last().fill("شارع الاختبار 5");
  await buyer.page.getByTestId("direct-order-phone").last().fill("0790000555");
  await shot(buyer, "1-buyer-form");
  await tap(buyer, "direct-order-submit");
  await see(buyer, /بانتظار (?:قبول )?البائع/u);
  steps.push("buyer ordered");
  await home(seller);
  await tap(seller, "new-order-open");
  await tap(seller, "direct-order-accept");
  await tap(seller, "order-carrier-open");
  const option = seller.page.getByTestId("order-carrier-option").last();
  await option.waitFor({ timeout: 30_000 });
  await option.click();
  await seller.widths("seller picks a driver", seller.page.getByTestId("order-carrier-send").last(), [320, 390]);
  await shot(seller, "2-seller-carriers");
  await tap(seller, "order-carrier-send");
  await see(seller, /بانتظار رده/u);
  steps.push("seller accepted and asked a driver");
  await carry("3-delivered");
  steps.push("driver delivered with the code");
  await home(seller);
  await tap(seller, "new-order-open");
  await see(seller, /أكّد عندما يصلك ثمنه/u);
  await shot(seller, "4-seller-confirm");
  await tap(seller, "direct-order-money");
  await see(seller, /اكتمل|تمت الصفقة/u);
  steps.push("seller confirmed the money: completed");

  // 2. Collected; the buyer asks for the driver.
  await buyer.newConversation();
  await buyer.say(`ابحث عن كرسي مكتب ${env.OD_TOKEN}`);
  await buyer.say("اشتري الأول");
  await tap(buyer, "direct-order-submit");
  await see(buyer, /بانتظار (?:قبول )?البائع/u);
  await home(seller);
  await tap(seller, "new-order-open");
  await tap(seller, "direct-order-accept");
  await seller.page.getByTestId("direct-order-accept").waitFor({ state: "detached" });
  await buyer.page.reload();
  await tap(buyer, "order-carrier-open");
  await buyer.page.getByTestId("carrier-city").fill("عمان");
  await buyer.page.getByTestId("carrier-area").fill("الجبيهة");
  await buyer.page.getByTestId("carrier-details").fill("شارع الاختبار 5");
  await tap(buyer, "carrier-place-next");
  await tap(buyer, "order-carrier-option");
  await shot(buyer, "5-buyer-carriers");
  await tap(buyer, "order-carrier-send");
  await see(buyer, /بانتظار رده/u);
  await carry("6-collected");
  await home(seller);
  await tap(seller, "new-order-open");
  await see(seller, /أكّد عندما يصلك ثمنه/u);
  await tap(seller, "direct-order-money");
  await see(seller, /اكتمل|تمت الصفقة/u);
  steps.push("a collected order brought by the buyer's driver: completed");
} catch (error) {
  failure = String(error?.stack ?? error).slice(0, 2000);
  for (const [label, page] of Object.entries(pages)) await page.screenshot({ path: `${env.OD_SHOTS}/failure-${label}.png` }).catch(() => {});
} finally {
  await browser?.close();
  writeFileSync(`${env.OD_SHOTS}/result.json`, JSON.stringify({ steps, failure, said: recorder.steps, checks: recorder.checks, pageErrors: recorder.pageErrors, externalRequests: recorder.externalRequests, modelFallbacks: recorder.modelFallbacks }));
}
process.exit(failure ? 1 : 0);
