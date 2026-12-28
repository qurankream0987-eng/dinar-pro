import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { createRecorder, openUser } from "./sc-ui-session.mjs";

/** «روح بِع لي» in one conversation each: the seller sets limits, a buyer asks, bargains and agrees, a searcher is told. */
const env = process.env;
const [webBase, apiOrigin] = [env.SA_WEB_BASE, env.SA_API_ORIGIN];
const recorder = createRecorder(webBase, apiOrigin);
const steps = [];
const pages = {};
let failure = null;
let browser;
try {
  browser = await chromium.launch({ executablePath: env.DINAR_CHROMIUM || env.CHROMIUM_PATH || undefined });
  const shot = (target, name) => target.screenshot({ path: `${env.SA_SHOTS}/${name}.png` });
  const seller = await openUser(browser, { webBase, apiOrigin, cookie: env.SA_SELLER, label: "seller", recorder });
  const page = (pages.seller = seller.page);
  await seller.newConversation();
  await seller.say("البائع والمسوّق");
  const card = page.getByTestId("sales-agent-card");
  await card.waitFor({ timeout: 45_000 });
  await page.getByTestId("sales-agent-state").getByText("ضع حدودك ليبدأ جاسم").waitFor();
  await page.getByTestId("sales-agent-lowest").fill("٢٥");
  await page.getByTestId("sales-agent-save").click();
  await card.getByRole("alert").getByText("أقل سعر تقبله").waitFor();
  await page.getByTestId("sales-agent-lowest").fill("١٥");
  await page.getByTestId("sales-agent-bulk-quantity").fill("3");
  await page.getByTestId("sales-agent-bulk-percent").fill("20");
  await page.getByTestId("sales-agent-delivery").fill("التوصيل داخل عمان بدينارين");
  await page.getByTestId("sales-agent-notes").fill("ضمان سنة من المحل");
  await seller.widths("the seller's limits", card, [320, 390, 1280]);
  await shot(card, "1-limits");
  await page.getByTestId("sales-agent-save").click();
  await page.getByTestId("sales-agent-state").getByText("جاسم يبيع عنك").waitFor();
  steps.push("the seller set the limits in the card");

  const buyer = await openUser(browser, { webBase, apiOrigin, cookie: env.SA_BUYER, label: "buyer", recorder });
  const shop = (pages.buyer = buyer.page);
  await buyer.newConversation();
  await buyer.say(`ابحث عن ${env.SA_TITLE}`);
  await buyer.say("هل عليها ضمان؟");
  await shop.getByText("ضمان سنة من المحل").first().waitFor();
  // «قدّم عرض سعر» draws the amount field in the page, and its button opens the offer's review.
  await buyer.say("قدّم عرض سعر");
  await shop.getByTestId("offer-amount-field").fill("١٠");
  await shot(shop, "2a-offer-field");
  await shop.getByTestId("offer-amount-review").click();
  await shop.getByText("إرسال العرض", { exact: true }).last().waitFor({ timeout: 45_000 });
  await buyer.say("إرسال العرض");
  await shop.getByText(/نيابةً عن البائع/u).first().waitFor();
  assert.doesNotMatch(await shop.locator("main").innerText(), /15 JOD|15\.000/u, "the lowest price is not shown");
  await shot(shop, "2-counter");
  await buyer.say("عرض مقابل 15.5");
  await buyer.say("نعم");
  await shop.getByText(/قبِل جاسم عرضك/u).first().waitFor();
  await shop.getByText("تم الاتفاق على هذا السعر؛ راجع الطلب من البطاقة.").first().waitFor();
  assert.equal(await shop.getByText("لم يُتفق على سعر بعد").count(), 0, "no receipt contradicts the agreement");
  await shot(shop, "3-agreed");
  await buyer.say("اطلبه");
  await shop.locator('[data-testid^="message-assistant-"]').last().getByText(/15\.5/u).first().waitFor();
  await shot(shop, "4-order");
  steps.push("the buyer asked, bargained, agreed and got the order card");

  const searcher = await openUser(browser, { webBase, apiOrigin, cookie: env.SA_SEARCHER, label: "searcher", recorder });
  pages.searcher = searcher.page;
  await searcher.newConversation();
  const strip = searcher.page.getByTestId("demand-alert-strip");
  await strip.getByText("ظهر ما بحثت عنه").waitFor({ timeout: 45_000 });
  assert.equal(await strip.getByText("ممول").count(), 0, "a free match carries no paid label");
  await shot(searcher.page, "5-searcher");
  await searcher.page.getByTestId("demand-alert-open").click();
  await searcher.page.getByText(/بحثت سابقًا عن/u).first().waitFor();
  steps.push("who searched and found nothing was told");

  await page.reload();
  await page.getByTestId("sales-agent-report").waitFor({ timeout: 45_000 });
  await seller.widths("the report", card, [320, 390, 1280]);
  const store = page.getByTestId("sales-store-offers");
  await store.getByText("باقة المتجر — 30 يومًا: 30 دينارًا أردنيًا").waitFor();
  assert.equal(await store.getByRole("button").count(), 2, "both lengths");
  await shot(card, "6-report");
  steps.push("the whole-store package is offered with its price");

  // An ordinary listing: the review the conversation moved past is opened again from its card, then sent.
  await buyer.newConversation();
  await buyer.say(`ابحث عن ${env.SA_PLAIN}`);
  await buyer.say("بدي أقدم عرض 90 دينار على الأول");
  await shop.getByTestId("negotiation-send").waitFor({ timeout: 45_000 });
  await buyer.say(`ابحث عن ${env.SA_PLAIN}`);
  await shop.getByTestId("negotiation-reopen").waitFor({ timeout: 45_000 });
  await shot(shop, "4a-passed");
  await shop.getByTestId("negotiation-reopen").click();
  await shop.getByTestId("negotiation-send").waitFor({ timeout: 45_000 });
  assert.equal(await shop.getByTestId("negotiation-reopen").count(), 0, "only the newest review can be acted on");
  await shop.getByTestId("negotiation-cancel").click();
  await shop.getByText("أُلغي العرض؛ لم يُرسل شيء للبائع.").first().waitFor();
  await shop.getByTestId("negotiation-send").waitFor({ state: "detached", timeout: 15_000 });
  await buyer.say("بدي أقدم عرض 90 دينار على الأول");
  await buyer.say("أؤكد");
  await shop.getByText("أُرسل عرضك للبائع").first().waitFor();
  await shop.getByText("لم يُتفق على سعر بعد").first().waitFor();
  assert.equal(await shop.getByTestId("negotiation-send").count(), 0, "a sent offer has no send button");
  await seller.newConversation();
  await seller.say("شو في جديد عندي؟");
  await seller.say("اقبل السعر");
  await seller.say("نعم");
  const strips = page.getByTestId("commercial-clarity-strip");
  await strips.first().waitFor({ timeout: 45_000 });
  assert.doesNotMatch(await strips.last().innerText(), /صاحب العرض الحالي/u);
  await shot(page, "4b-seller-agreed");
  await shop.reload();
  await shop.getByText("تم الاتفاق على السعر بعد هذه الخطوة.").first().waitFor({ timeout: 45_000 });
  assert.equal(await shop.getByText("لم يُتفق على سعر بعد").count(), 0, "the earlier step does not contradict the agreement");
  // The notice «ردّ على عرضك».
  await shop.goto(`${webBase}/ai?openSurface=offers`);
  await shop.getByText(/قبل البائع عرضك/u).first().waitFor({ timeout: 45_000 });
  await shot(shop, "4c-notice");
  steps.push("a passed offer was reviewed again and sent, and the notice opened on the seller's answer");

  // A counter: the seller sees the amount before sending, the buyer opens the notice and answers with a button.
  const other = searcher.page;
  await searcher.newConversation();
  await searcher.say(`ابحث عن ${env.SA_PLAIN}`);
  await searcher.say("بدي أقدم عرض 80 دينار على الأول");
  await other.getByText("عرض السعر بانتظار تأكيدك").first().waitFor({ timeout: 45_000 }).catch(() => {});
  await searcher.say("أؤكد");
  await other.getByText("أُرسل عرضك للبائع").first().waitFor();
  await other.locator('[data-testid="action-receipt"][data-lifecycle="REQUIRES_CONFIRMATION"]').first().waitFor({ state: "detached", timeout: 15_000 });
  await seller.newConversation();
  await seller.say("شو في جديد عندي؟");
  await seller.say("عرض مضاد 85");
  assert.match(await page.getByTestId("negotiation-proposed").last().innerText(), /85/u);
  await shot(page, "4d-counter-review");
  await seller.say("نعم");
  await other.goto(`${webBase}/ai?openSurface=offers`);
  await other.getByTestId("negotiation-confirm").waitFor({ timeout: 45_000 });
  assert.match(await other.getByTestId("negotiation-counter").last().innerText(), /85/u);
  assert.equal(await other.getByTestId("negotiation-decline").count(), 1);
  await shot(other, "4e-counter-card");
  await searcher.say("عروض أسعاري");
  // The only offer: its card opens straight away.
  await other.getByTestId("negotiation-confirm").last().waitFor({ timeout: 45_000 });
  await other.getByTestId("negotiation-confirm").last().click();
  await other.getByText("تم الاتفاق على السعر بعد التحقق").first().waitFor({ timeout: 45_000 });
  steps.push("a counter was answered with a button, from its own card");

  // The same among other offers: the list itself has the buttons.
  await searcher.newConversation();
  await searcher.say(`ابحث عن ${env.SA_PLAIN}`);
  await searcher.say("بدي أقدم عرض 80 دينار على الأول");
  await searcher.say("إرسال العرض");
  await seller.newConversation();
  await seller.say("شو في جديد عندي؟");
  await seller.say("عرض مضاد 86");
  await seller.say("نعم");
  await searcher.newConversation();
  await searcher.say("عروض أسعاري");
  await other.locator('[data-testid^="negotiation-accept-"]').waitFor({ timeout: 45_000 });
  assert.ok((await other.getByTestId("negotiation-item").count()) > 1, "more than one offer in the list");
  await shot(other, "4f-counter-list");
  await other.locator('[data-testid^="negotiation-reject-"]').click();
  await other.getByText("تأكيد الرفض").last().click();
  await other.getByText(/رُفض|رفضت/u).last().waitFor({ timeout: 45_000 });
  steps.push("a counter among other offers was refused with the list's own button");
} catch (error) {
  failure = String(error?.stack ?? error).slice(0, 2000);
  for (const [label, target] of Object.entries(pages)) await target.screenshot({ path: `${env.SA_SHOTS}/failure-${label}.png` }).catch(() => {});
} finally {
  await browser?.close();
  writeFileSync(`${env.SA_SHOTS}/result.json`, JSON.stringify({ steps, failure, said: recorder.steps, checks: recorder.checks, pageErrors: recorder.pageErrors, externalRequests: recorder.externalRequests, modelFallbacks: recorder.modelFallbacks, consoleErrors: recorder.consoleErrors }, null, 2));
}
process.exit(failure ? 1 : 0);
