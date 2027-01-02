import test from "node:test";
import assert from "node:assert/strict";
import { hasExplicitMarketplaceSearchIntent } from "../src/ai/marketplace-intent";
import { promisesWebSearch, webSearchQuery } from "../src/ai/web-request";

test("WR-1 a plain request for a web search names what to look for", () => {
  for (const [message, query] of [
    ["ابحث في الإنترنت: متى تأسست مدينة عمّان الحديثة؟", "متى تأسست مدينة عمان الحديثة"],
    ["شو آخر أخبار الطقس في عمان اليوم؟ ابحث في الانترنت", "شو آخر أخبار الطقس في عمان اليوم"],
    ["ابحث في النت عن متى تأسست أمانة عمان", "متى تأسست أمانة عمان"],
    ["جاسم ابحثلي بالنت عن سعر الذهب اليوم", "سعر الذهب اليوم"],
    ["دورلي على جوجل عن أفضل وقت لزراعة الزيتون", "أفضل وقت لزراعة الزيتون"],
    ["Search the web for solar panel efficiency 2026", undefined],
    ["Search on the web for solar panel efficiency 2026", "solar panel efficiency 2026"],
  ] as const) assert.equal(webSearchQuery(message), query, message);
});

test("WR-2 everything else is left as it was", () => {
  for (const message of ["ابحث عنه في النت", "ابحث في الإنترنت", "ابحث عن هذا في النت", "دورلي على فني يصلح مشكلة في النت", "ابحث عن كنبة في عمان", "أبي راوتر نت", "عندي مشكلة في النت", "كيف أبيع على الإنترنت؟"])
    assert.equal(webSearchQuery(message), undefined, message);
});

test("WR-3 a colon after the web's name does not turn the request into a market search", () => {
  assert.equal(hasExplicitMarketplaceSearchIntent("ابحث في الإنترنت: متى تأسست مدينة عمّان الحديثة؟"), false);
  assert.equal(hasExplicitMarketplaceSearchIntent("ابحث عن كنبة في عمان"), true);
});

test("WR-4 a promise to search is told from an answer and from a market search", () => {
  for (const reply of ["أبشر، رح أبحثلك عن حالة الطقس في عمان اليوم وأعطيك آخر التحديثات.", "سأبحث لك الآن عن تاريخ تأسيس أمانة عمان الكبرى عبر الإنترنت.", "I'll search for that now."]) assert.ok(promisesWebSearch(reply), reply);
  for (const reply of ["تأسست بلدية عمان عام 1909.", "سأبحث لك في عروض السوق.", "تقدر تبحث في جوجل.", ""]) assert.ok(!promisesWebSearch(reply), reply);
});
