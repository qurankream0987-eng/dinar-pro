import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { createRecorder, openUser } from "./sc-ui-session.mjs";

/**
 * CONNECT-01 in the real browser: after registering, the owner runs the business from the
 * conversation's card: picks one of the three participation modes, sees it persist, opens the
 * agreements, reports, team and catalog, and imports one of the store's products.
 */
const env = process.env;
const webBase = env.CM_WEB_BASE;
const apiOrigin = env.CM_API_ORIGIN;
const cookie = env.CM_COOKIE;
const resultPath = env.CM_RESULT_PATH;
if (!webBase || !apiOrigin || !cookie || !resultPath) throw new Error("Missing Connect modes browser configuration.");

const recorder = createRecorder(webBase, apiOrigin);
const checks = [];
let failure;
let browser;

try {
  browser = await chromium.launch({ headless: true, executablePath: env.CHROMIUM_PATH ?? env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const owner = await openUser(browser, { webBase, apiOrigin, cookie, label: "connect-modes", recorder });
  const page = owner.page;
  // Registration stays on the page; how customers buy is chosen in the conversation.
  await page.goto("/connect");
  await page.getByTestId("connect-portal").waitFor({ timeout: 45_000 });
  await page.getByTestId("connect-register").first().click();
  await page.getByTestId("connect-partner-status").waitFor({ timeout: 45_000 });
  for (const gone of ["connect-mode-panel", "connect-agreements-section", "connect-dashboard"]) assert.equal(await page.getByTestId(gone).count(), 0, `${gone} left the page`);
  assert.equal(await page.getByTestId("connect-in-chat").getByRole("link").count(), 6);
  checks.push("the page registers the business and sends its daily work to the conversation");

  await owner.newConversation();
  await owner.say("وضع المشاركة");
  const panel = page.getByTestId("connect-mode-panel");
  await panel.waitFor({ timeout: 45_000 });
  const mode = () => page.getByTestId("connect-mode-current").getAttribute("data-mode");
  assert.equal(await mode(), "BUY_ON_MERCHANT_WEBSITE", "registration keeps the existing referral mode");
  assert.equal(await panel.locator('input[type="radio"]').count(), 3);
  const text = await panel.innerText();
  for (const label of ["بيع منتجات موقعي داخل جاسم", "عرض منتجاتي في جاسم والشراء من موقعي", "البيع داخل جاسم ومن موقعي معًا"]) assert.ok(text.includes(label), label);
  checks.push("the card offers exactly the three modes with Arabic labels and explanations");

  // Keyboard: the radio group is operable without a mouse.
  await page.getByTestId("connect-mode-SELL_INSIDE_DINAR").focus();
  await page.keyboard.press("Space");
  await page.getByTestId("connect-mode-save").click();
  await page.getByText("حُفظ وضع المشاركة").waitFor({ timeout: 45_000 });
  assert.equal(await mode(), "SELL_INSIDE_DINAR");
  assert.equal(await page.getByTestId("connect-cap-native").getAttribute("data-enabled"), "false", "native checkout is never enabled by a mode");
  assert.equal(await page.getByTestId("connect-cap-internal").getAttribute("data-enabled"), "false", "chosen but not yet eligible");
  checks.push("a mode is chosen by keyboard and saved; the card shows what is and is not enabled");
  await owner.widths("connect mode panel", panel, [320, 390, 1280]);

  await page.reload();
  await panel.waitFor({ timeout: 45_000 });
  assert.equal(await mode(), "SELL_INSIDE_DINAR");
  await panel.locator('[data-testid="connect-mode-HYBRID"]').check();
  await page.getByTestId("connect-mode-save").click();
  await page.getByText("حُفظ وضع المشاركة").waitFor({ timeout: 45_000 });
  assert.equal(await mode(), "HYBRID");
  checks.push("the mode persists after a reload and the owner changes it again");

  // The other sections open in the same card.
  for (const [tab, inside] of [["AGREEMENTS", page.getByTestId("connect-agreements-section")], ["REPORTS", page.getByTestId("connect-dashboard")], ["TEAM", page.getByRole("region", { name: "صلاحيات فريق Connect" })], ["CATALOG", page.getByTestId("connect-import")]]) {
    await page.getByTestId(`connect-store-tab-${tab}`).click();
    await inside.waitFor({ timeout: 45_000 });
    await owner.widths(`connect card ${tab}`, page.getByTestId("connect-store-card"), [320, 390, 1280]);
  }
  checks.push("agreements, reports, team and catalog open in the card at 320/390/1280");

  // A product read from the store becomes a Jassim listing by the owner's confirmation in the card.
  const seeded = await fetch(env.CM_SEED_URL, { method: "POST" });
  assert.equal(seeded.status, 204);
  await owner.say("استورد منتجات موقعي");
  const card = page.getByTestId("connect-store-card").last();
  await card.getByTestId("connect-import-open").first().click();
  const form = card.getByTestId("connect-import-form");
  await form.waitFor({ timeout: 45_000 });
  assert.match(await form.innerText(), /25\.500 JOD/u, "the price is the store's own");
  assert.equal(await form.locator('input[name*="price" i]').count(), 0, "the owner cannot type a price");
  await form.getByTestId("connect-import-photo").setInputFiles({ name: "p.png", mimeType: "image/png", buffer: Buffer.from(env.CM_PHOTO, "base64") });
  await form.getByTestId("connect-import-city").fill("عمان");
  await form.getByTestId("connect-import-area").fill("خلدا");
  await form.getByTestId("connect-import-fulfilment").selectOption("PICKUP");
  await form.getByTestId("connect-import-quantity").fill("4");
  for (const attribute of await form.locator('[data-testid^="connect-import-attribute-"]').all())
    if (await attribute.evaluate((node) => node.tagName) === "SELECT") await attribute.selectOption({ index: 1 }); else await attribute.fill("جديد");
  assert.equal(await form.getByTestId("connect-import-submit").isDisabled(), true, "nothing is published before consent to show the phone");
  await form.getByTestId("connect-import-share-phone").check();
  await owner.widths("connect import form", form, [320, 390, 1280]);
  if (env.CM_SHOT) await page.screenshot({ path: env.CM_SHOT, fullPage: true });
  await form.getByTestId("connect-import-submit").click();
  await card.getByTestId("connect-import-done").waitFor({ timeout: 45_000 });
  assert.equal(new URL(page.url()).pathname.includes("connect"), false, "the owner never left the conversation");
  checks.push("the owner imports a store product from the card with their photo, place and stock");
} catch (error) {
  failure = error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error);
} finally {
  writeFileSync(resultPath, JSON.stringify({
    checks: [...checks, ...recorder.checks],
    failure,
    pageErrors: recorder.pageErrors,
    consoleErrors: recorder.consoleErrors,
    externalRequests: recorder.externalRequests,
    horizontalOverflow: recorder.horizontalOverflow,
  }, null, 2));
  await browser?.close().catch(() => undefined);
}
