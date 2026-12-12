import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { createRecorder, openUser } from "./sc-ui-session.mjs";

/**
 * H8 — JassimAI 1.0 acceptance journeys in the real web app (Chromium), Arabic RTL, phone (390)
 * and desktop (1440), model calls blocked. Each journey runs on its own and records PASS or FAIL
 * with what the user saw, so one run maps the release honestly; the API test decides which are
 * required. Journey ids follow the owner's lists: letters A–N and numbers 1–15.
 *
 *   J4  budget phone search: only real offers within the budget
 *   J13/E  refining the request keeps the earlier constraint (budget)
 *   F   open an offer's details and come back to the same conversation
 *   J/J12  compare two real offers on their stored facts
 *   N   a request with no matching offer gets an honest empty state, nothing invented
 *   J15 conflicting sale answers stay unresolved
 *   K/J9  a seller's «أبيع …» becomes a draft for review, never a published listing
 *   H   no cart, checkout, payment or orders anywhere in the journeys above
 */
const env = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
};
const webBase = env("AJ_WEB_BASE");
const apiOrigin = env("AJ_API_ORIGIN");
const resultPath = env("AJ_RESULT_PATH");
const shots = env("AJ_SHOTS");
const ids = JSON.parse(env("AJ_IDS"));
const titles = JSON.parse(env("AJ_TITLES"));
const recorder = createRecorder(webBase, apiOrigin);
const basicAuth = process.env.AJ_BASIC_USER ? { username: process.env.AJ_BASIC_USER, password: process.env.AJ_BASIC_PASS ?? "" } : undefined;
const gateHeaders = basicAuth ? { Authorization: `Basic ${Buffer.from(`${basicAuth.username}:${basicAuth.password}`).toString("base64")}` } : {};
const outcome = { journeys: [] };
const WIDTHS = [390, 1440];
let browser;
let fatal;

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const resultIds = async (reply) =>
  (await reply.locator('[data-testid^="button-open-result-"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid")))).map((id) => id.replace("button-open-result-", ""));
const noCommerce = async (user, where) => {
  const page = user.page;
  assert.equal(await page.locator('[data-testid^="button-add-to-cart"], [data-testid="link-cart"], [data-testid="sidebar-cart"]').count(), 0, `${where}: no cart`);
  assert.equal(await page.locator('nav a[href="/orders"], a[href="/checkout"]').count(), 0, `${where}: no orders or checkout link`);
  assert.doesNotMatch(await page.locator("main, body").first().innerText(), /أضف للسلة|إتمام الشراء|ادفع الآن|Checkout/u, `${where}: no purchase wording`);
};

async function journey(id, title, user, run) {
  const started = Date.now();
  try {
    await run();
    await noCommerce(user, id);
    outcome.journeys.push({ id, title, status: "PASS", ms: Date.now() - started });
  } catch (error) {
    await user.page.screenshot({ path: `${shots}/${id}-failure.png`, fullPage: true }).catch(() => undefined);
    const seen = (await user.page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(-700);
    outcome.journeys.push({ id, title, status: "FAIL", reason: String(error?.message ?? error).slice(0, 400), seen, ms: Date.now() - started });
  }
}

try {
  browser = await chromium.launch({ executablePath: process.env.DINAR_CHROMIUM || undefined });
  const buyer = await openUser(browser, { webBase, apiOrigin, cookie: env("AJ_BUYER_COOKIE"), label: "buyer", recorder, basicAuth });
  const seller = await openUser(browser, { webBase, apiOrigin, cookie: env("AJ_SELLER_COOKIE"), label: "seller", recorder, basicAuth });
  recorder.allowedHosts.add("images.example.test");
  for (const user of [buyer, seller]) await user.context.route("https://images.example.test/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));

  await buyer.newConversation();
  await journey("J4", "مشتري هاتف بميزانية: عروض حقيقية ضمن الميزانية فقط", buyer, async () => {
    const reply = await buyer.say(`أبي جوال ${ids.tag} بأقل من 200 دينار`);
    const found = await resultIds(reply);
    assert.ok(found.includes(ids.samsung) && found.includes(ids.xiaomi), `both in-budget phones: ${JSON.stringify(found)}`);
    assert.ok(!found.includes(ids.iphone), "the phone above the budget is not offered");
    await buyer.widths("J4 results", reply, WIDTHS);
    await buyer.page.screenshot({ path: `${shots}/J4-390.png` });
  });

  await journey("J13", "تغيير الطلب أثناء البحث يحافظ على القيود السابقة", buyer, async () => {
    const reply = await buyer.say("بس سامسونج");
    const found = await resultIds(reply);
    assert.ok(found.includes(ids.samsung), `samsung kept: ${JSON.stringify(found)}`);
    assert.ok(!found.includes(ids.iphone), "the budget from the previous turn still applies");
    assert.ok(!found.includes(ids.xiaomi), "the new brand constraint applies");
    await buyer.widths("J13 refined", reply, WIDTHS);
  });

  await journey("J12", "مقارنة عرضين حقيقيين على بياناتهما المخزنة", buyer, async () => {
    await buyer.say(`أبي جوال ${ids.tag} بأقل من 200 دينار`);
    const reply = await buyer.say("قارن الأول والثاني");
    const text = await reply.innerText();
    assert.ok(text.includes(titles.samsung) || text.includes(titles.xiaomi), `the comparison names the real offers: ${text.slice(0, 300)}`);
    assert.match(text, /180|140/u, "the stored prices, not invented ones");
    await buyer.widths("J12 comparison", reply, WIDTHS);
    await buyer.page.screenshot({ path: `${shots}/J12-390.png` });
  });

  await journey("F", "فتح تفاصيل العرض والعودة للمحادثة نفسها دون فقدان السياق", buyer, async () => {
    const reply = await buyer.say(`أبي جوال ${ids.tag} بأقل من 200 دينار`);
    const before = await buyer.page.locator('[data-testid^="message-assistant-"]').count();
    await reply.locator(`[data-testid="button-open-result-${ids.samsung}"]`).first().click();
    const contact = buyer.page.getByTestId("button-contact-seller").last();
    await contact.waitFor({ timeout: 30_000 });
    assert.match(await buyer.page.locator("body").innerText(), new RegExp(titles.samsung));
    await buyer.page.setViewportSize({ width: 1440, height: 1000 });
    await buyer.page.screenshot({ path: `${shots}/F-details-1440.png` });
    await buyer.page.setViewportSize({ width: 390, height: 844 });
    await buyer.page.keyboard.press("Escape");
    await buyer.page.getByTestId("input-ai-composer").waitFor({ timeout: 15_000 });
    const after = await buyer.page.locator('[data-testid^="message-assistant-"]').count();
    assert.ok(after >= before, `the conversation is still there (${before} → ${after})`);
    const next = await buyer.say("بس سامسونج");
    assert.ok((await resultIds(next)).includes(ids.samsung), "the context survives the details view");
  });

  await journey("N", "طلب بلا عرض مطابق: حالة فارغة صادقة دون اختلاق", buyer, async () => {
    await buyer.newConversation();
    const reply = await buyer.say(`أبي طائرة درون صناعية ${ids.tag}`);
    assert.equal((await resultIds(reply)).length, 0, "no invented offer");
    assert.match(await reply.innerText(), /لا يوجد|لم أجد|ما لقيت|لا توجد|غير متوفر/u, "the reply says so plainly");
    await buyer.widths("N empty", reply, WIDTHS);
  });

  await journey("J15", "تعارض تأكيدات البيع يبقي الحالة غير محسومة", buyer, async () => {
    await buyer.newConversation();
    const results = await buyer.say(`أبي ${titles.vacuum}`);
    const contact = results.locator(`[data-testid="button-contact-seller-${ids.vacuum}"]`).first();
    await contact.waitFor({ timeout: 30_000 });
    await buyer.click(contact);
    await buyer.newConversation();
    const sales = await buyer.say("تأكيدات البيع");
    const card = sales.locator('[data-testid="sale-confirmation"]').first();
    await card.waitFor({ timeout: 30_000 });
    await buyer.click(card.locator('[data-testid^="sale-yes-"]').first());
    const reportId = await (async () => {
      const response = await fetch(`${apiOrigin}/api/sale-reports?pending=true`, { headers: { ...gateHeaders, Cookie: env("AJ_SELLER_COOKIE") } });
      const rows = await response.json();
      return (rows.find((row) => row.listingId === ids.vacuum) ?? rows[0])?.id;
    })();
    assert.ok(reportId, "the seller has the question");
    const answer = await fetch(`${apiOrigin}/api/sale-reports/${reportId}/answer`, {
      method: "POST",
      headers: { ...gateHeaders, "Content-Type": "application/json", Cookie: env("AJ_SELLER_COOKIE"), Origin: apiOrigin },
      body: JSON.stringify({ answer: "NO" }),
    });
    assert.equal(answer.status, 200, `seller answer: ${answer.status}`);
    await buyer.newConversation();
    const again = await buyer.say("تأكيدات البيع");
    // The card lists only questions awaiting the viewer, so a settled conflict leaves it; the
    // stored outcome must be UNRESOLVED and the screen must never claim a completed sale.
    const stored = await (await fetch(`${apiOrigin}/api/sale-reports`, { headers: { ...gateHeaders, Cookie: env("AJ_BUYER_COOKIE") } })).json();
    const mine = stored.find((row) => row.id === reportId);
    assert.equal(mine?.status, "UNRESOLVED", "conflicting answers stay unresolved");
    assert.match(mine?.statusText ?? "", /غير محسومة/u);
    assert.match(await again.innerText(), /غير محسومة/u, "the buyer sees the unresolved outcome");
    await seller.newConversation();
    const sellerView = await seller.say("تأكيدات البيع");
    assert.match(await sellerView.innerText(), /غير محسومة/u, "the seller sees the unresolved outcome");
    await seller.widths("J15 seller unresolved", sellerView, WIDTHS);
    assert.doesNotMatch(await again.innerText(), /أفاد الطرفان بإتمام البيع|تم البيع/u, "no completed sale is claimed");
    await buyer.widths("J15 unresolved", again, WIDTHS);
    await buyer.page.screenshot({ path: `${shots}/J15-390.png` });
  });

  await journey("K", "بائع يكتب «أبيع …»: مسودة للمراجعة، ولا نشر دون موافقته", seller, async () => {
    const before = await (await fetch(`${apiOrigin}/api/listings/mine`, { headers: { ...gateHeaders, Cookie: env("AJ_SELLER_COOKIE") } })).text();
    await seller.newConversation();
    const reply = await seller.say(`أبيع غسالة ${ids.tag} مستعملة بسعر 90 دينار`);
    const text = await reply.innerText();
    assert.match(text, /مسودة|راجع|مراجعة|أكمل|صورة|انشر/u, `a draft or the next missing field, not a publication: ${text.slice(0, 300)}`);
    assert.doesNotMatch(text, /نُشر إعلانك|تم النشر/u, "nothing is published by a sentence");
    const after = await (await fetch(`${apiOrigin}/api/listings/mine`, { headers: { ...gateHeaders, Cookie: env("AJ_SELLER_COOKIE") } })).text();
    assert.equal(after.includes(`غسالة ${ids.tag}`) && /"status":"ACTIVE"/.test(after) && !before.includes(`غسالة ${ids.tag}`) ? "published" : "not published", "not published");
    await seller.widths("K draft", reply, WIDTHS);
    await seller.page.screenshot({ path: `${shots}/K-390.png` });
  });
} catch (error) {
  fatal = error;
} finally {
  outcome.recorder = recorder;
  outcome.fatal = fatal ? String(fatal?.stack ?? fatal) : null;
  writeFileSync(resultPath, JSON.stringify(outcome, null, 2));
  await browser?.close();
}
if (fatal) throw fatal;
