/**
 * Jassim Ads — the seller's follow-up questions about a running campaign (directive §7).
 *
 * Pure and offline. It proves that «كم بقي», «كم ظهور» and «كم نقرة» reach the details turn that
 * reads the recorded events, and that they are not mistaken for a new campaign or an approval.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { adsCampaignAction } from "../src/ai/task-session/ads-conversation-intent.ts";

test("ACC-01: «كم بقي على انتهاء حملتي» asks for the campaign details", () => {
  assert.deepEqual(adsCampaignAction("كم بقي على انتهاء حملتي؟"), { kind: "CAMPAIGN_DETAILS" });
});

test("ACC-02: the recorded numbers are a details question, not a new campaign", () => {
  assert.deepEqual(adsCampaignAction("كم مرة ظهر إعلاني؟"), { kind: "CAMPAIGN_DETAILS" });
  assert.deepEqual(adsCampaignAction("كم نقرة سجلت حملتي؟"), { kind: "CAMPAIGN_DETAILS" });
  assert.deepEqual(adsCampaignAction("كم يوم متبقي للحملة؟"), { kind: "CAMPAIGN_DETAILS" });
  assert.deepEqual(adsCampaignAction("كم بقي؟"), { kind: "CAMPAIGN_DETAILS" });
  // The same words about anything else are not a campaign question.
  for (const other of ["كم متبقي من رسائلي اليوم؟", "كم يوم يستغرق التوصيل؟", "كم بقي من المخزون؟", "كم مرة أقدر أستخدم جاسم؟"]) assert.equal(adsCampaignAction(other), null, other);
  assert.equal(adsCampaignAction("ألغي الإعلان المسودة"), null, "a listing draft, not a paid campaign");
  assert.deepEqual(adsCampaignAction("ألغي الإعلان"), { kind: "STOP_CAMPAIGN" });
  assert.deepEqual(adsCampaignAction("شو نتائج حملتي؟"), { kind: "CAMPAIGN_DETAILS" });
});

test("ACC-03: the details word keeps working", () => {
  assert.equal(adsCampaignAction("تفاصيل الحملة")?.kind, "CAMPAIGN_DETAILS");
  assert.deepEqual(adsCampaignAction("تفاصيل الحملة 2"), { kind: "CAMPAIGN_DETAILS", index: 2 });
});

test("ACC-04: a details question is not an approval and not a stop", () => {
  assert.notEqual(adsCampaignAction("كم بقي على انتهاء حملتي؟")?.kind, "APPROVE");
  assert.notEqual(adsCampaignAction("كم بقي على انتهاء حملتي؟")?.kind, "STOP_CAMPAIGN");
});

test("ACC-05: the campaign list still answers when the seller asks for the campaigns", () => {
  assert.deepEqual(adsCampaignAction("حملاتي"), { kind: "LIST_CAMPAIGNS", scope: "ALL" });
  assert.deepEqual(adsCampaignAction("حملاتي السابقة"), { kind: "LIST_CAMPAIGNS", scope: "PAST" });
});
