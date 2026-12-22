/**
 * Jassim Ads — the campaign card in the unified conversation, and extending a live campaign
 * (2026-12-16). Disposable local PostgreSQL only; real HTTP turns, real wallet, real ledger.
 *
 *  CE-01 the sentences: hide, show, extend, «أوقف هذا الإعلان», in Arabic dialects and English.
 *  CE-02 a campaign paid in the conversation is a server campaign: linked to the conversation, to its
 *        delivery row, paid from the sandbox wallet, and listed by «حملاتي».
 *  CE-03 «أخفِ بطاقة الحملة» removes the card only: the campaign, the delivery row and the ledger
 *        are unchanged.
 *  CE-04 «أعد بطاقة حملتي» rebuilds the card from the server: paid, live, with its end date; no
 *        second charge, and the seller is not asked to authorise again.
 *  CE-05 in another conversation with no draft, «أعد بطاقة حملتي» shows that campaign's details.
 *  CE-06 «مدّد الحملة» on a live campaign: its window is fixed once it starts (database rule), so it
 *        is not stretched or duplicated; the seller is told when it ends and how to renew. Nothing charged.
 *  CE-07 «زد ميزانية الحملة السابقة» with two campaigns and no context asks which one; naming the
 *        product answers it. Nothing charged.
 *  CE-08 «أوقف هذا الإعلان» stops the campaign authorised in this conversation; the rebuilt card says
 *        it is stopped; «جدّد الحملة» asks the duration, quotes, and «موافق» pays one new period for
 *        the same product and placement with nothing re-entered; a second «موافق» charges nothing.
 *  CE-10 a renewal whose catalog price changed after the quote is not charged; the seller is told
 *        the new price.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { commercialLedger, db, listingPromotions, pool, promotionCampaigns, promotionProducts } from "@workspace/db";
import { account, conversation, publish, run, server, turn, type Actor } from "./ads-harness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { payCampaignFromWallet, readAdWallet } from "../src/lib/ads/ad-wallet";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { adsCampaignAction } from "../src/ai/task-session/ads-conversation-intent";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";

await seedApprovedAdCatalog({ marketCode: "JO" });
const market = await marketFor({ actor: { activeMarketId: "JO" } });
after(async () => {
  server.close();
  await pool.end();
});

const DAY_MS = 86_400_000;
async function topUp(userId: string, amountMinor: number) {
  const intent = await createTopupIntent({ userId, market, amountMinor, idempotencyKey: `ce-test-${randomUUID()}` });
  assert.equal((await simulateTopupCapture({ userId, market, topupId: intent.id })).credited, true);
}
const purchasesOf = (userId: string) =>
  db.select().from(commercialLedger).where(and(eq(commercialLedger.userId, userId), eq(commercialLedger.entryType, "PROMOTION_PURCHASE")));
const promotionsOf = (listingId: string) => db.select().from(listingPromotions).where(eq(listingPromotions.listingId, listingId));
const available = async (userId: string) => {
  const wallet = await readAdWallet(userId, market);
  return wallet.status === "AVAILABLE" ? wallet.availableMinor : -1;
};

const seller = await account("continuity");
const other = await account("other-continuity");
const title = `مكنسة روبوت ${run}`;
const listing = await publish(seller, title, "120.000");

let conv = "";
let promotionId = "";

test("CE-01 the sentences for hiding, restoring, extending and stopping", () => {
  for (const message of ["أخفِ بطاقة الحملة", "اخفي البطاقة", "شيل البطاقة", "hide the campaign card"]) assert.deepEqual(adsCampaignAction(message), { kind: "HIDE_CARD" }, message);
  for (const message of ["أعد بطاقة حملتي", "رجعلي البطاقة", "وريني بطاقة الحملة", "show my campaign card", "restore the card"])
    assert.deepEqual(adsCampaignAction(message), { kind: "SHOW_CARD" }, message);
  // A budget sentence is marked as one (2026-12-18): a live per-click campaign can take more budget.
  assert.deepEqual(adsCampaignAction("زد ميزانية الحملة السابقة"), { kind: "EXTEND", budget: true });
  assert.deepEqual(adsCampaignAction("مدّد الحملة أسبوعًا"), { kind: "EXTEND", days: 7 });
  assert.deepEqual(adsCampaignAction("مدد الحملة 14 يوم"), { kind: "EXTEND", days: 14 });
  assert.deepEqual(adsCampaignAction("أضف أسبوعًا للحملة"), { kind: "EXTEND", days: 7 });
  assert.deepEqual(adsCampaignAction("extend my campaign by 14 days"), { kind: "EXTEND", days: 14 });
  for (const message of ["أوقف هذا الإعلان", "وقف هالاعلان", "stop this ad"]) assert.deepEqual(adsCampaignAction(message), { kind: "STOP_CAMPAIGN" }, message);
  // PR-A1c: a pause says so and pauses; it is no longer read as the confirmed stop.
  for (const message of ["pause my campaign", "أوقف الحملة مؤقتًا"]) assert.deepEqual(adsCampaignAction(message), { kind: "PAUSE_CAMPAIGN" }, message);
  assert.deepEqual(adsCampaignAction("أوقف الحملة الثانية"), { kind: "STOP_CAMPAIGN", index: 2 });
  assert.deepEqual(adsCampaignAction("استأنف الحملة الأولى"), { kind: "RESUME_CAMPAIGN", index: 1 });
  // «اعتمد الحملة» is an approval, never an extension («مد» inside «اعتمد»).
  assert.deepEqual(adsCampaignAction("اعتمد الحملة"), { kind: "APPROVE" });
  assert.equal(adsCampaignAction("كم مدة الحملة"), null);
});

test("CE-02 a campaign paid in the conversation is a server campaign linked to it", async () => {
  await topUp(seller.id, 20_000);
  conv = await conversation(seller);
  const first = await turn(seller, conv, "جاسم، أريد أن أروج بضاعتي");
  assert.equal(first.status, 200, first.raw);
  if (!first.card) assert.equal((await turn(seller, conv, "الأول")).status, 200);
  assert.equal((await turn(seller, conv, "بدي بوست")).status, 200);
  const opened = await turn(seller, conv, "اجعل الحملة لمدة أسبوع");
  assert.equal(opened.card?.budget?.status, "SUFFICIENT", opened.raw);
  const approved = await turn(seller, conv, "موافق");
  assert.equal(approved.card?.payment?.state, "WALLET_CHARGED", approved.raw);
  const rows = await promotionsOf(listing);
  assert.equal(rows.length, 1);
  promotionId = rows[0]!.id;
  assert.ok(rows[0]!.campaignId, "the delivery row belongs to a campaign");
  const [campaign] = await db.select().from(promotionCampaigns).where(eq(promotionCampaigns.id, rows[0]!.campaignId!));
  assert.equal(campaign?.sellerId, seller.id);
  assert.equal(campaign?.listingId, listing);
  assert.equal(campaign?.conversationId, conv, "the campaign remembers the conversation it was authorised in");
  assert.equal(campaign?.status, "ACTIVE");
  assert.equal(campaign?.paymentProviderKey, "ADS_WALLET_SANDBOX");
  assert.equal(campaign?.totalMinor, 4_000);
  const listed = await turn(seller, conv, "حملاتي");
  assert.equal(listed.status, 200, listed.raw);
  assert.match(listed.body, new RegExp(title), listed.body);
  const details = await turn(seller, conv, "تفاصيل الحملة");
  assert.match(details.body, /محفظة الإعلانات التجريبي/, "the payment source is named honestly");
  assert.doesNotMatch(details.body, /مزود الدفع/);
});

test("CE-03 hiding the card changes nothing on the server", async () => {
  const [before] = await promotionsOf(listing);
  const charges = (await purchasesOf(seller.id)).length;
  const credit = await available(seller.id);
  const hidden = await turn(seller, conv, "أخفِ بطاقة الحملة");
  assert.equal(hidden.status, 200, hidden.raw);
  assert.equal(hidden.card, null, "no campaign card in this answer");
  assert.match(hidden.body, /لم تتغير ولم تُحذف/);
  const [after] = await promotionsOf(listing);
  assert.equal(after?.status, "ACTIVE");
  assert.equal(after?.expiresAt.getTime(), before!.expiresAt.getTime());
  assert.equal((await purchasesOf(seller.id)).length, charges);
  assert.equal(await available(seller.id), credit);
});

test("CE-04 restoring the card rebuilds it from the server, paid and live, with no second charge", async () => {
  const charges = (await purchasesOf(seller.id)).length;
  const credit = await available(seller.id);
  const shown = await turn(seller, conv, "أعد بطاقة حملتي");
  assert.equal(shown.status, 200, shown.raw);
  assert.ok(shown.card, shown.raw);
  assert.equal(shown.card.subject?.id, listing, "no re-entry: the same product");
  assert.equal(shown.card.slot?.key, "BOOST");
  assert.equal(shown.card.days, 7);
  assert.equal(shown.card.payment?.state, "WALLET_CHARGED", "the rebuilt card knows it is paid");
  assert.match(shown.body, /مدفوعة ومسجّلة على الخادم/);
  assert.match(shown.body, /قائمة حتى \d{4}-\d{2}-\d{2}/);
  assert.doesNotMatch(shown.body, /جاهزة لموافقتك/, "an authorisation already given is not asked again");
  assert.equal((await purchasesOf(seller.id)).length, charges);
  assert.equal(await available(seller.id), credit);
  assert.equal((await promotionsOf(listing)).length, 1);
});

test("CE-05 in another conversation, «أعد بطاقة حملتي» shows that campaign from the server", async () => {
  const fresh = await conversation(seller);
  const shown = await turn(seller, fresh, "أعد بطاقة حملتي");
  assert.equal(shown.status, 200, shown.raw);
  assert.match(shown.body, new RegExp(title), shown.body);
  assert.match(shown.body, /كل الأرقام من أحداث سجلها الخادم فقط/);
  assert.equal((await promotionsOf(listing)).length, 1);
});

test("CE-06 a live campaign is not stretched: the seller is told when it ends and how to renew", async () => {
  const [before] = await promotionsOf(listing);
  const charges = (await purchasesOf(seller.id)).length;
  const credit = await available(seller.id);
  for (const message of ["مدّد الحملة", "مدّد الحملة أسبوعًا", "زد ميزانية الحملة"]) {
    const answered = await turn(seller, conv, message);
    assert.equal(answered.status, 200, answered.raw);
    assert.match(answered.body, new RegExp(`قائمة حتى ${before!.expiresAt.toISOString().slice(0, 10)}`), answered.body);
    assert.match(answered.body, /مدة الحملة القائمة ثابتة بعد بدئها/);
    assert.match(answered.body, /قل «جدّد الحملة»/);
  }
  const rows = await promotionsOf(listing);
  assert.equal(rows.length, 1, "no second campaign row");
  assert.equal(rows[0]!.expiresAt.getTime(), before!.expiresAt.getTime(), "the window is unchanged");
  assert.equal((await purchasesOf(seller.id)).length, charges, "nothing charged");
  assert.equal(await available(seller.id), credit);
});

let second = "";
test("CE-07 an ambiguous «previous campaign» asks which; naming the product answers", async () => {
  second = await publish(seller, `سماعة لاسلكية ${run}`, "40.000");
  const paid = await payCampaignFromWallet({ actorId: seller.id, market, listingId: second, productId: "dev-product_boost-7d-JO", idempotencyKey: `ce-07-${run}` });
  assert.equal(paid.status, "PAID");
  const fresh = await conversation(seller);
  const charges = (await purchasesOf(seller.id)).length;
  const asked = await turn(seller, fresh, "زد ميزانية الحملة السابقة");
  assert.equal(asked.status, 200, asked.raw);
  assert.match(asked.body, /أي حملة تقصد/);
  assert.match(asked.body, new RegExp(title));
  assert.match(asked.body, /سماعة لاسلكية/);
  const named = await turn(seller, fresh, `مدّد حملة سماعة لاسلكية ${run} أسبوعًا`);
  assert.match(named.body, new RegExp(`حملة «سماعة لاسلكية ${run}»`), named.body);
  assert.equal((await purchasesOf(seller.id)).length, charges, "questions charge nothing");
});

test("CE-08 stop in the conversation, then renew the same product and placement with nothing re-entered", async () => {
  const stop = await turn(seller, conv, "أوقف هذا الإعلان");
  assert.equal(stop.status, 200, stop.raw);
  assert.match(stop.body, new RegExp(`سأوقف حملة «${title}»`), "the campaign of this conversation, not the newest one");
  const confirmed = await turn(seller, conv, "نعم");
  assert.equal(confirmed.status, 200, confirmed.raw);
  const [row] = await promotionsOf(listing);
  assert.equal(row?.status, "CANCELLED", confirmed.body);
  assert.equal((await promotionsOf(second))[0]?.status, "ACTIVE", "the other campaign is untouched");
  const shown = await turn(seller, conv, "أعد بطاقة حملتي");
  assert.match(shown.body, /حالتها الآن: موقوفة/, shown.body);

  const charges = (await purchasesOf(seller.id)).length;
  const asked = await turn(seller, conv, "جدّد الحملة");
  assert.match(asked.body, /لكم يوم تريد تجديدها/, asked.body);
  assert.match(asked.body, /7 يومًا بـ4 JOD/);
  // A wallet that cannot be read is said so, never reported as a shortfall, and nothing is offered to
  // approve. The read is made to fail by hiding the wallet table of this disposable database for one turn.
  await db.execute(sql`alter table commercial_accounts rename to commercial_accounts_hidden_ce08`);
  let unreadable;
  try {
    unreadable = await turn(seller, conv, "جدّد الحملة أسبوعًا");
  } finally {
    await db.execute(sql`alter table commercial_accounts_hidden_ce08 rename to commercial_accounts`);
  }
  assert.equal(unreadable.status, 200, unreadable.raw);
  assert.match(unreadable.body, /لا أستطيع قراءة رصيد محفظة الإعلانات الآن/, unreadable.body);
  assert.doesNotMatch(unreadable.body, /الرصيد لا يكفي|ينقص/, unreadable.body);
  const notApproved = await turn(seller, conv, "موافق");
  assert.equal((await purchasesOf(seller.id)).length, charges, `a refused quote holds nothing to approve: ${notApproved.body}`);
  const quoted = await turn(seller, conv, "جدّد الحملة أسبوعًا");
  assert.match(quoted.body, new RegExp(`تجديد حملة «${title}»`), quoted.body);
  assert.match(quoted.body, /السعر من كتالوج السوق: 4 JOD/);
  assert.equal((await purchasesOf(seller.id)).length, charges, "a quote charges nothing");
  const credit = await available(seller.id);
  const approved = await turn(seller, conv, "موافق");
  assert.equal(approved.status, 200, approved.raw);
  assert.match(approved.body, /وجدّدتُ الحملة 7 يومًا/, approved.body);
  assert.equal((await purchasesOf(seller.id)).length, charges + 1);
  assert.equal(await available(seller.id), credit - 4_000);
  const rows = await promotionsOf(listing);
  const live = rows.filter((item) => item.status === "ACTIVE");
  assert.equal(live.length, 1, "one live row for the renewed period");
  assert.equal(live[0]!.placementSnapshot, "PRODUCT_BOOST");
  const [campaign] = await db.select().from(promotionCampaigns).where(eq(promotionCampaigns.id, live[0]!.campaignId!));
  assert.equal(campaign?.conversationId, conv);
  const again = await turn(seller, conv, "موافق");
  assert.equal(again.status, 200, again.raw);
  assert.equal((await purchasesOf(seller.id)).length, charges + 1, "no second charge");
});

test("CE-09 «اعرض البطاقة» or «renew» with no campaign word stays out of Ads in a conversation with no campaign", async () => {
  const other = await account("continuity-no-ads");
  const fresh = await conversation(other);
  for (const sentence of ["اعرض البطاقة", "renew my passport", "جدد اشتراكي في النادي"]) {
    const reply = await turn(other, fresh, sentence);
    assert.equal(reply.status, 200, reply.raw);
    assert.doesNotMatch(reply.body, /لا توجد لديك حملة/, `${sentence}: ${reply.body}`);
  }
});

test("CE-10 a renewal whose catalog price changed after the quote is not charged", async () => {
  const stop = await turn(seller, conv, "أوقف هذا الإعلان");
  assert.equal(stop.status, 200, stop.raw);
  assert.equal((await turn(seller, conv, "نعم")).status, 200);
  assert.ok((await promotionsOf(listing)).every((row) => row.status !== "ACTIVE"), "the renewed period was stopped");
  const charges = (await purchasesOf(seller.id)).length;
  const quoted = await turn(seller, conv, "جدّد الحملة أسبوعًا");
  assert.match(quoted.body, /السعر من كتالوج السوق: 4 JOD/, quoted.body);
  const [product] = await db.select().from(promotionProducts).where(eq(promotionProducts.id, "dev-product_boost-7d-JO"));
  await db.update(promotionProducts).set({ priceMinor: 5_000 }).where(eq(promotionProducts.id, "dev-product_boost-7d-JO"));
  try {
    const approved = await turn(seller, conv, "موافق");
    assert.equal(approved.status, 200, approved.raw);
    assert.match(approved.body, /تغيّر سعر هذا الموضع منذ عرضته عليك/, approved.body);
    assert.equal((await purchasesOf(seller.id)).length, charges, "nothing charged at a price the seller did not see");
  } finally {
    await db.update(promotionProducts).set({ priceMinor: product!.priceMinor }).where(eq(promotionProducts.id, "dev-product_boost-7d-JO"));
  }
});
