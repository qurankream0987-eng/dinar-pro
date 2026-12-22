/**
 * P1 (Batch 1, 2026-12-12) — one authoritative Ads card path, proven before anything is switched off.
 *
 * Three paths answer ads sentences today:
 *   SURFACE          ai/task-session/ads-campaign-service.ts  (card in the conversation, task snapshot)
 *   CampaignBuilder  ai/commerce-turn.ts via ads-assistant-turn (plan / store plan / results)
 *   PROMOTION        ai/promotion-turn.ts                       (older simulated-purchase block)
 * The legacy two stay ON by default (DINAR_ADS_LEGACY_CAMPAIGN_BUILDER / DINAR_ADS_LEGACY_PROMOTION_TURN):
 * the parity cases below record what SURFACE does not cover yet (payment/activation, store subjects),
 * so switching them off is an owner decision, not this batch's.
 *
 *  AP-01 default routing is unchanged: each sentence reaches the path it reached before.
 *  AP-02 parity gaps, as facts: SURFACE never activates or charges; it does not take store subjects.
 *  AP-03 legacy CampaignBuilder off: listing plan and results sentences reach the SURFACE card; a store
 *        sentence gets an honest answer (no legacy card, nothing changed).
 *  AP-04 legacy PROMOTION off: its sentences no longer open PROMOTION blocks; nothing is bought.
 *  AP-05 create → edit → reload → continue on the SURFACE card, from the server's stored state only.
 *  AP-06 permissions and errors: another seller cannot read the conversation; a seller without
 *        listings gets NO_SUBJECT; prices come from the catalog only (no client or mock price).
 *  AP-07 with the legacy PROMOTION path off, an older review card cannot be confirmed (409); cancel still works.
 *  AP-08 (PR-A1a) legacy CampaignBuilder off: a store sentence opens a SURFACE store card (store placement,
 *        catalog price) and «وافقت» pays it from the sandbox ads wallet once.
 *  AP-09 (PR-A1a) the gaps that still keep the legacy paths ON, as facts. Switching both off on 2026-12-22
 *        failed these acceptance cases, each closed by a later PR before the default changes (PR-A1z):
 *        G1 (closed by PR-A1c, AP-09): SURFACE now presets the slot and the shortest catalog duration.
 *        G2 pause/resume/stop by ordinal: closed in SURFACE by PR-A1c (AP-10). The legacy picker cases in
 *           block-e (E04–E07, E-MANAGE) assert legacy surfaces and are rewritten when PR-A1z retires it.
 *        G3 (withdrawn by PR-A1b): run each on its own database with both legacy paths off, experience-upgrade
 *           and next-g3 pass (their 2026-12-22 failures came from a usage policy left by an earlier suite in a
 *           shared chain). block-e E35 fails only because E-MANAGE (G2) stops before its phrases run.
 *        G4 (closed by PR-A3, AP-11): «ادفع بالبطاقة» on the SURFACE card opens the configured provider's
 *           page through startPromotionCheckout; only the signed confirmation starts the campaign.
 *        G5 store builder with display placements (jassim-ads-campaigns GSFM-02). Narrowed by AP-08 here.
 *
 * Disposable local PostgreSQL only; no model key; no payment provider.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { businessProfiles, db, listingPromotions, offers, pool, promotionCampaigns } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { readAdWallet } from "../src/lib/ads/ad-wallet";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { appendCommercialPolicy } from "../src/lib/commercial-policy-append";
import { getCommercialPolicy } from "../src/lib/commercial-policy";
import { registerPromotionBillingProvider, unregisterPromotionBillingProvider } from "../src/lib/promotion-billing";
import { applyPromotionProviderEvent } from "../src/lib/promotion-payments";

import { UPLOADED_PHOTO, resolveUploadedPhotos, uploadListingPhoto } from "./listing-photo-fixture";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
const run = randomUUID().slice(0, 5);

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = Math.floor(Math.random() * 30_000);
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const r = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", "X-Forwarded-For": `198.18.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await r.text();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 51_790_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Ad-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `AdsParity ${label}`,
    accountCountry: "KW",
    phoneCountryCode: "+965",
    phoneNumber,
    password,
    confirmPassword: password,
    acceptTerms: true,
    verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie };
}
const photo = UPLOADED_PHOTO;
async function publish(seller: Actor, title: string, price: string) {
  const created = await request(
    "/listings",
    "POST",
    {
      title,
      description: `${title} — بحالة ممتازة مع العلبة`,
      category: "إلكترونيات",
      categoryId: "electronics",
      area: "خلدا",
      city: "عمان",
      attributes: { condition: "مستعمل" },
      unitPrice: price,
      inventoryMode: "LIMITED",
      availableQuantity: 2,
      fulfilmentType: "PICKUP",
      imageUrl: photo,
      imageUrls: [],
      contactSharing: { phone: true, whatsapp: false },
      paymentMethods: ["CASH_DIRECT"],
    },
    seller.cookie,
  );
  assert.equal(created.status, 201, created.raw);
  await db.update(offers).set({ data: { ...(created.data as Record<string, unknown>), imageUrl: photo, imageUrls: [photo] } }).where(eq(offers.id, created.data.id));
  return created.data.id as string;
}
async function conversation(actor: Actor) {
  const created = await request("/ai/conversations", "POST", {}, actor.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}
/** One turn through the real route; returns the stored assistant message and its block payload. */
async function turn(actor: Actor, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: actor.cookie, origin: new URL(base).origin },
    body: JSON.stringify({ message, clientMessageId: randomUUID() }),
  });
  // The route streams: the stored turn is the event of type "complete".
  const raw = await response.text();
  const data = raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => {
      try {
        return JSON.parse(line.slice(5));
      } catch {
        return null;
      }
    })
    .find((event) => event?.type === "complete");
  const blocks = data?.assistantMessage?.blocks ?? data?.blocks ?? [];
  const payload = blocks.find((block: any) => block?.payload?.card || block?.payload?.resultSetId)?.payload ?? {};
  return { status: response.status, data, raw, payload, card: payload.adsCampaign ?? null, body: String(data?.assistantMessage?.body ?? "") };
}

await seedApprovedAdCatalog({ marketCode: "JO" });
const seller = await account("seller");
const other = await account("other");
const empty = await account("empty");
const phone = await publish(seller, `سماعة سوني ${run}`, "90.000");
after(async () => {
  delete process.env.DINAR_ADS_LEGACY_CAMPAIGN_BUILDER;
  delete process.env.DINAR_ADS_LEGACY_PROMOTION_TURN;
  server.close();
  await pool.end();
});
const legacy = (builder: boolean, promotion: boolean) => {
  process.env.DINAR_ADS_LEGACY_CAMPAIGN_BUILDER = builder ? "true" : "false";
  process.env.DINAR_ADS_LEGACY_PROMOTION_TURN = promotion ? "true" : "false";
};
const blocksOf = (reply: Awaited<ReturnType<typeof turn>>) => (reply.data?.assistantMessage?.blocks ?? []) as any[];
/** Which path answered, from the stored blocks: CampaignBuilder carries `commerce`, the PROMOTION block
 * carries `promotion`, and the SURFACE card is the PROMOTION surface carrying neither (its card is `adsCampaign`). */
const queryKinds = (reply: Awaited<ReturnType<typeof turn>>) =>
  blocksOf(reply).map((block) => {
    const payload = block?.payload ?? {};
    if (payload.commerce) return "COMMERCE";
    if (payload.promotion) return "PROMOTION";
    if (payload.adsCampaign || payload.surface === "PROMOTION") return "ADS_CAMPAIGN";
    return String(payload.surface ?? block?.type ?? "");
  });
async function livePromotions(listingId: string) {
  return db.select().from(listingPromotions).where(eq(listingPromotions.listingId, listingId));
}

test("AP-01 PR-A1z default routing: both legacy paths are off; their sentences reach the SURFACE card", async () => {
  delete process.env.DINAR_ADS_LEGACY_CAMPAIGN_BUILDER;
  delete process.env.DINAR_ADS_LEGACY_PROMOTION_TURN;
  const conv = await conversation(seller);
  const open = await turn(seller, conv, "أريد أن أروج بضاعتي");
  assert.equal(open.status, 200, open.raw);
  assert.ok(open.card, "the SURFACE card answers the opening sentence");
  const plan = await turn(seller, await conversation(seller), "روّج لهذا المنتج");
  assert.ok(!queryKinds(plan).includes("COMMERCE"), `CampaignBuilder no longer answers by default: ${queryKinds(plan)}`);
  assert.ok(plan.card, `the SURFACE card answers the plan sentence: ${plan.raw}`);
  const prices = await turn(seller, await conversation(seller), "أسعار الترويج");
  assert.ok(!queryKinds(prices).includes("PROMOTION"), `no PROMOTION block by default: ${queryKinds(prices)}`);
  // Either path comes back with its flag set to "true".
  legacy(true, true);
  const back = await turn(seller, await conversation(seller), "روّج لهذا المنتج");
  assert.ok(queryKinds(back).includes("COMMERCE"), `CampaignBuilder answers when turned on: ${queryKinds(back)}`);
  const pricesBack = await turn(seller, await conversation(seller), "أسعار الترويج");
  assert.ok(queryKinds(pricesBack).includes("PROMOTION"), `the PROMOTION block answers when turned on: ${queryKinds(pricesBack)}`);
  delete process.env.DINAR_ADS_LEGACY_CAMPAIGN_BUILDER;
  delete process.env.DINAR_ADS_LEGACY_PROMOTION_TURN;
});

test("AP-02 parity gaps are facts: SURFACE never activates or charges, and takes no store subject", async () => {
  delete process.env.DINAR_ADS_LEGACY_CAMPAIGN_BUILDER;
  const conv = await conversation(seller);
  await turn(seller, conv, "أريد أن أروج بضاعتي");
  await turn(seller, conv, "اجعل الحملة لمدة أسبوع");
  const prepared = await turn(seller, conv, "جهّز الإعلان");
  assert.equal(prepared.status, 200, prepared.raw);
  // The furthest a SURFACE campaign goes: prepared, waiting for a payment integration that is not on.
  assert.equal(prepared.card?.state, "AWAITING_PAYMENT_INTEGRATION", prepared.raw);
  assert.equal((await livePromotions(phone)).length, 0, "no placement row is created by the SURFACE path");
  assert.equal((await db.select().from(promotionCampaigns).where(eq(promotionCampaigns.sellerId, seller.id))).length, 0, "no campaign row, no charge");
  // Store subjects: the SURFACE builder declines them (the store plan stays with CampaignBuilder).
  const store = await turn(seller, await conversation(seller), "أريد أن أروج متجري");
  assert.ok(!store.card, "no SURFACE card for a store subject");
});

test("AP-03 legacy CampaignBuilder off: plan and results reach the SURFACE card; store gets an honest answer", async () => {
  legacy(false, true);
  const plan = await turn(seller, await conversation(seller), "روّج لهذا المنتج");
  assert.equal(plan.status, 200, plan.raw);
  assert.ok(plan.card, plan.raw);
  assert.equal(plan.card.subject?.id, phone, "the seller's own listing is the subject");
  assert.ok(!queryKinds(plan).includes("COMMERCE"));
  const results = await turn(seller, await conversation(seller), "كيف تسير حملاتي؟");
  assert.equal(results.status, 200, results.raw);
  assert.ok(!queryKinds(results).includes("COMMERCE"), `no legacy results card: ${queryKinds(results)}`);
  assert.ok(queryKinds(results).includes("ADS_CAMPAIGN"), results.raw);
  const store = await turn(seller, await conversation(seller), "روّج لمتجري");
  assert.equal(store.status, 200, store.raw);
  assert.ok(!queryKinds(store).includes("COMMERCE"), "no legacy store card");
  assert.match(store.body, /المتجر|متجر/);
  assert.equal((await livePromotions(phone)).length, 0, "nothing changed");
});

test("AP-04 legacy PROMOTION off: its sentences open no PROMOTION block and buy nothing", async () => {
  legacy(true, false);
  for (const sentence of ["أسعار الترويج", "اعرض حملاتي"]) {
    const reply = await turn(seller, await conversation(seller), sentence);
    assert.equal(reply.status, 200, reply.raw);
    assert.ok(!queryKinds(reply).includes("PROMOTION"), `${sentence}: ${queryKinds(reply)}`);
    assert.ok(queryKinds(reply).includes("ADS_CAMPAIGN"), `${sentence} reaches the SURFACE card: ${queryKinds(reply)}`);
  }
  // Known limit (reported): «ميز إعلاني» is also claimed by commerce-turn's own product router
  // (FEATURED/VIP purchase review), which this batch's flags do not gate. It never reaches PROMOTION.
  const featured = await turn(seller, await conversation(seller), "ميز إعلاني");
  assert.ok(!queryKinds(featured).includes("PROMOTION"), `ميز إعلاني: ${queryKinds(featured)}`);
  assert.equal((await livePromotions(phone)).length, 0, "nothing is bought");
});

test("AP-05 create, edit, reload and continue on the SURFACE card from stored server state", async () => {
  legacy(false, false);
  const conv = await conversation(seller);
  const created = await turn(seller, conv, "روّج لهذا المنتج");
  assert.ok(created.card, created.raw);
  const edited = await turn(seller, conv, "اجعل الحملة لمدة أسبوع");
  assert.equal(edited.card?.days, 7);
  const placed = await turn(seller, conv, "غيّر موضع الإعلان إلى الشريط فوق المحادثة");
  assert.equal(placed.card?.slot?.key, "TOP_BAR");
  assert.equal(placed.card?.days, 7, "the earlier choice is kept");
  assert.equal(placed.card?.price?.source, "SERVER_CATALOG");
  const reloaded = await request(`/ai/conversations/${conv}`, "GET", undefined, seller.cookie);
  assert.equal(reloaded.status, 200, reloaded.raw);
  const cards = (reloaded.data?.messages ?? []).flatMap((message: any) => message.blocks ?? []).map((block: any) => block?.payload?.adsCampaign).filter(Boolean);
  assert.equal(cards.at(-1)?.slot?.key, "TOP_BAR", "the reload shows the stored card");
  const resumed = await turn(seller, conv, "أكمل الإعلان");
  assert.equal(resumed.card?.slot?.key, "TOP_BAR");
  assert.equal(resumed.card?.days, 7, "nothing is asked again after a reload");
});

test("AP-06 permissions, errors and no mock state", async () => {
  legacy(false, false);
  const conv = await conversation(seller);
  await turn(seller, conv, "روّج لهذا المنتج");
  const foreignRead = await request(`/ai/conversations/${conv}`, "GET", undefined, other.cookie);
  assert.equal(foreignRead.status, 404, "another seller cannot read the campaign conversation");
  const none = await turn(empty, await conversation(empty), "روّج لهذا المنتج");
  assert.equal(none.status, 200, none.raw);
  assert.ok(!none.card, "no card without an own listing");
  assert.match(none.body, /لا توجد لديك إعلانات منشورة/);
  const week = await turn(seller, conv, "اجعل الحملة لمدة أسبوع");
  // 7 days in the main placement is the approved catalog price; nothing comes from the client or a mock.
  assert.equal(week.card?.price?.source, "SERVER_CATALOG", week.raw);
  assert.ok(Number(week.card?.price?.totalMinor) > 0);
});

test("AP-07 legacy PROMOTION off: an older review card can be cancelled but never confirmed (409, nothing bought)", async () => {
  legacy(true, false);
  const before = (await db.select().from(promotionCampaigns)).length;
  const confirm = await request(`/ai/promotion-actions/${randomUUID()}/action`, "POST", { action: "CONFIRM" }, seller.cookie);
  assert.equal(confirm.status, 409, confirm.raw);
  assert.match(confirm.raw, /هذا المسار متوقف/);
  // CANCEL is not refused by the flag: it reaches the normal lookup (an unknown review is not found).
  const cancel = await request(`/ai/promotion-actions/${randomUUID()}/action`, "POST", { action: "CANCEL" }, seller.cookie);
  assert.notEqual(cancel.status, 409, cancel.raw);
  assert.equal((await db.select().from(promotionCampaigns)).length, before, "nothing created");
  assert.deepEqual(await livePromotions(phone), [], "no listing promotion");
});

test("AP-08 legacy CampaignBuilder off: a store sentence opens a SURFACE store card and «وافقت» pays it from the ads wallet once", async () => {
  legacy(false, true);
  const owner = await account("store");
  const reviewer = await account("store-reviewer");
  await publish(owner, `منتج متجر ${run}`, "40.000");
  const businessId = randomUUID();
  await db.insert(businessProfiles).values({
    id: businessId,
    ownerUserId: owner.id,
    marketId: "JO",
    displayName: `متجر التكافؤ ${run}`,
    normalizedName: `parity-${businessId}`,
    categoryKey: "OTHER",
    legalName: "Synthetic Store",
    legalForm: "COMPANY",
    verificationStatus: "VERIFIED",
    verifiedAt: new Date(),
    verifiedBy: reviewer.id,
    publicationStatus: "PUBLISHED",
    idempotencyKey: randomUUID(),
  });
  const market = await marketFor({ actor: { activeMarketId: "JO" } });
  const intent = await createTopupIntent({ userId: owner.id, market, amountMinor: 100_000, idempotencyKey: `ap08-${randomUUID()}` });
  assert.equal((await simulateTopupCapture({ userId: owner.id, market, topupId: intent.id })).credited, true);

  const conv = await conversation(owner);
  const opened = await turn(owner, conv, "أريد أن أروج متجري");
  assert.equal(opened.status, 200, opened.raw);
  assert.ok(!queryKinds(opened).includes("COMMERCE"), `no legacy store plan: ${queryKinds(opened)}`);
  assert.ok(opened.card, `a SURFACE card for the store: ${opened.raw}`);
  assert.equal(opened.card.subject?.id, businessId, "the owner's own store is the subject");
  const week = await turn(owner, conv, "اجعل الحملة لمدة أسبوع");
  assert.equal(week.card?.days, 7, week.raw);
  assert.equal(week.card?.price?.source, "SERVER_CATALOG", week.raw);
  const approved = await turn(owner, conv, "وافقت");
  assert.equal(approved.status, 200, approved.raw);
  const again = await turn(owner, conv, "وافقت");
  assert.equal(again.status, 200, again.raw);
  const wallet = await readAdWallet(owner.id, market);
  assert.equal(wallet.status, "AVAILABLE");
  const price = Number(week.card?.price?.totalMinor);
  assert.ok(price > 0, week.raw);
  assert.equal(wallet.status === "AVAILABLE" ? wallet.spentMinor : -1, price, `charged once, the catalog price: ${approved.body} / ${again.body}`);
});

test("AP-09 gap G1 closed (PR-A1c): with both legacy paths off, «روّج لهذا المنتج» presets a slot and a duration", async () => {
  legacy(false, false);
  const plan = await turn(seller, await conversation(seller), "روّج لهذا المنتج");
  assert.equal(plan.status, 200, plan.raw);
  assert.ok(plan.card, plan.raw);
  assert.ok(plan.card.slot?.key, `a slot on the first turn: ${plan.raw}`);
  assert.ok(Number(plan.card.days) > 0, `a duration on the first turn: ${plan.raw}`);
  assert.equal(plan.card.price?.source, "SERVER_CATALOG", "the price is the catalog row for that duration");
  assert.match(plan.body, /اقترحت مدة/, "said as a suggestion the seller can change");
});

test("AP-10 gap G2 (PR-A1c): pause, resume and stop a paid campaign by its number in «اعرض حملاتي», legacy off", async () => {
  legacy(false, false);
  const owner = await account("manage");
  const listing = await publish(owner, `مصباح ${run}`, "30.000");
  // A boost is sold only for a listing with a real uploaded photo (the fixed-refund suite does the same).
  const real = await uploadListingPhoto(base, owner.cookie);
  const [row] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, listing));
  await db.update(offers).set({ data: { ...(row!.data as Record<string, unknown>), imageUrl: real, imageUrls: [real] } }).where(eq(offers.id, listing));
  const market = await marketFor({ actor: { activeMarketId: "JO" } });
  const intent = await createTopupIntent({ userId: owner.id, market, amountMinor: 100_000, idempotencyKey: `ap10-${randomUUID()}` });
  assert.equal((await simulateTopupCapture({ userId: owner.id, market, topupId: intent.id })).credited, true);
  const conv = await conversation(owner);
  const opened = await turn(owner, conv, "أريد أن أروج بضاعتي");
  assert.equal(opened.status, 200, opened.raw);
  assert.equal((await turn(owner, conv, "بدي بوست")).status, 200);
  const quoted = await turn(owner, conv, "اجعل الحملة لمدة أسبوع");
  assert.equal(quoted.card?.price?.source, "SERVER_CATALOG", quoted.raw);
  const approved = await turn(owner, conv, "موافق");
  assert.equal(approved.card?.payment?.state, "WALLET_CHARGED", approved.body);
  const status = async () => (await db.select({ status: listingPromotions.status }).from(listingPromotions).where(eq(listingPromotions.listingId, listing)))[0]?.status;
  assert.equal(await status(), "ACTIVE", "the wallet-paid boost serves");

  const list = await turn(owner, conv, "اعرض حملاتي");
  assert.match(list.body, /1\. «مصباح/, list.body);
  const paused = await turn(owner, conv, "أوقف الحملة الأولى مؤقتًا");
  assert.equal(paused.status, 200, paused.raw);
  assert.ok(!queryKinds(paused).includes("PROMOTION"), `answered by SURFACE: ${queryKinds(paused)}`);
  assert.match(paused.body, /أوقفت حملة «مصباح/, paused.body);
  assert.equal(await status(), "PAUSED");
  assert.match((await turn(owner, conv, "أوقف الحملة الأولى مؤقتًا")).body, /موقوفة مؤقتًا بالفعل|ليست نشطة/, "a second pause changes nothing");
  const resumed = await turn(owner, conv, "استأنف الحملة الأولى");
  assert.match(resumed.body, /استأنفت حملة «مصباح/, resumed.body);
  assert.equal(await status(), "ACTIVE");
  assert.match((await turn(owner, conv, "علّق الحملة رقم 9")).body, /لا توجد حملة بالرقم 9/);
  assert.equal(await status(), "ACTIVE", "an unknown number changes nothing");
  // A stranger's number never reaches this campaign.
  assert.doesNotMatch((await turn(other, await conversation(other), "أوقف الحملة الأولى مؤقتًا")).body, /مصباح/);
  assert.equal(await status(), "ACTIVE");
  const ask = await turn(owner, conv, "أوقف الحملة الأولى");
  assert.match(ask.body, /سأوقف حملة «مصباح/, ask.body);
  assert.equal(await status(), "ACTIVE", "a stop waits for confirmation");
  assert.equal((await turn(owner, conv, "نعم أوقفها")).status, 200);
  assert.notEqual(await status(), "ACTIVE");
});

test("AP-11 gap G4 (PR-A3): «ادفع بالبطاقة» opens the configured provider's page; only its signed PAID starts the campaign", async () => {
  legacy(false, false);
  const checkouts = new Map<string, string>();
  // Any provider the market's policy names: this suite registers a test gateway, never a real one.
  registerPromotionBillingProvider({
    key: "parity-gateway",
    displayName: "بوابة اختبار التطابق",
    currencies: new Set(["JOD"]),
    async createCheckout(input) {
      const id = `pg_${checkouts.size + 1}_${run}`;
      checkouts.set(id, input.promotionId);
      return { checkoutId: id, checkoutUrl: `https://pay.parity-gateway.example/${id}` };
    },
    async checkoutUrl(id) {
      return `https://pay.parity-gateway.example/${id}`;
    },
  });
  const before = await getCommercialPolicy("JO");
  process.env.DINAR_JASSIM_ADS_PAYMENTS = "true";
  try {
    const owner = await account("provider");
    const listing = await publish(owner, `مروحة ${run}`, "25.000");
    const real = await uploadListingPhoto(base, owner.cookie);
    const [offer] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, listing));
    await db.update(offers).set({ data: { ...(offer!.data as Record<string, unknown>), imageUrl: real, imageUrls: [real] } }).where(eq(offers.id, listing));
    const conv = await conversation(owner);
    assert.equal((await turn(owner, conv, "أريد أن أروج بضاعتي")).status, 200);
    assert.equal((await turn(owner, conv, "بدي بوست")).status, 200);
    const quoted = await turn(owner, conv, "اجعل الحملة لمدة أسبوع");
    const price = Number(quoted.card?.price?.totalMinor);
    assert.ok(price > 0, quoted.raw);

    // Provider payments off for this market: an honest refusal, nothing reserved.
    const off = await turn(owner, conv, "ادفع بالبطاقة");
    assert.match(off.body, /لم يُخصم أي مبلغ/, off.body);
    assert.equal((await livePromotions(listing)).length, 0, "no campaign without a provider");

    await appendCommercialPolicy({ marketId: "JO", policy: { advertisingBillingActivation: "PROVIDER_DIRECT", advertisingBillingProvider: "parity-gateway" }, actorId: null });
    const page = await turn(owner, conv, "ادفع بالبطاقة");
    assert.equal(page.status, 200, page.raw);
    assert.equal(page.card?.payment?.state, "AWAITING_PROVIDER", page.raw);
    assert.match(String(page.card?.payment?.checkoutUrl), /^https:\/\/pay\.parity-gateway\.example\//);
    assert.match(page.body, /بوابة اختبار التطابق/);
    assert.match(page.body, /لم يُخصم شيء بعد/);
    const again = await turn(owner, conv, "ادفع بالبطاقة");
    assert.equal(again.card?.payment?.checkoutUrl, page.card?.payment?.checkoutUrl, "one page per draft");
    const rows = await livePromotions(listing);
    assert.equal(rows.length, 1, "one pending campaign, not two");
    const row = rows[0]!;
    assert.deepEqual([row.status, row.paymentStatus, row.paymentSource], ["PENDING_PAYMENT", "PROVIDER_PENDING", "PROVIDER_DIRECT"]);
    assert.equal(row.priceMinorSnapshot, price, "the provider is asked for the catalog price the card showed");

    const amount = (price / 1000).toFixed(3);
    const wrong = await applyPromotionProviderEvent({ providerKey: "parity-gateway", eventId: `ap11w_${run}`, type: "PAID", eventType: "payment", digest: `ap11w_${run}`, promotionId: row.id, expectedAccountId: "acct", facts: { status: "paid", ownerUserId: owner.id, subtotal: { amount: "0.500", currency: "JOD" }, total: { amount: "0.500", currency: "JOD" } } });
    assert.notEqual(wrong.outcome, "APPLIED", "a different amount never starts it");
    assert.equal((await livePromotions(listing))[0]!.status, "PENDING_PAYMENT");
    const paid = await applyPromotionProviderEvent({ providerKey: "parity-gateway", eventId: `ap11_${run}`, type: "PAID", eventType: "payment", digest: `ap11_${run}`, promotionId: row.id, expectedAccountId: "acct", facts: { status: "paid", ownerUserId: owner.id, subtotal: { amount, currency: "JOD" }, total: { amount, currency: "JOD" } } });
    assert.equal(paid.outcome, "APPLIED", JSON.stringify(paid));
    const active = (await livePromotions(listing))[0]!;
    assert.deepEqual([active.status, active.paymentStatus], ["ACTIVE", "PROVIDER_PAID"]);
  } finally {
    await appendCommercialPolicy({ marketId: "JO", policy: { advertisingBillingActivation: before.advertisingBillingActivation, advertisingBillingProvider: before.advertisingBillingProvider }, actorId: null });
    unregisterPromotionBillingProvider("parity-gateway");
    delete process.env.DINAR_JASSIM_ADS_PAYMENTS;
  }
});
