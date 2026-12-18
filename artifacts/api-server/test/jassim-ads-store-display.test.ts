/**
 * Jassim Ads — store cards: the same daily frequency cap as listing ads, and every click on a store
 * card checked for invalid traffic before it is counted (2026-12-18). Disposable local PostgreSQL only;
 * real sandbox wallet, real serving and click paths. No money moves.
 *
 *  SD-01 a store card is counted once per viewer per impression window, not once a day, as listing
 *        impressions are.
 *  SD-02 a viewer who has seen a store card the capped number of times in a day is not shown it again;
 *        another viewer and an anonymous visitor still are.
 *  SD-03 a click on a store card is recorded with its facts and a verdict; a qualified click counts.
 *  SD-04 clicks from one address beyond the flood limit are recorded as invalid and not counted.
 *  SD-05 the database keeps one subject per click: a listing or a store, never both or neither.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { adClickEvents, businessProfiles, db, pool, storePromotionEvents } from "@workspace/db";
import { account, publish, run, server, type Actor } from "./ads-harness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { payStoreCampaignFromWallet } from "../src/lib/ads/ad-wallet";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { recordStoreEvent, servingStoreItems } from "../src/lib/promotion-campaigns";
import { displayPlacementEngagement } from "../src/lib/welcome-ads";
import { DEFAULT_IVT_POLICY } from "../src/lib/ads/ivt-policy";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
process.env.ADS_FREQUENCY_CAP = "3";

await seedApprovedAdCatalog({ marketCode: "JO" });
const market = await marketFor({ actor: { activeMarketId: "JO" } });
after(async () => {
  server.close();
  await pool.end();
});

const STORE_7D = "dev-store_boost-7d-JO";
const HOUR_MS = 3_600_000;

async function topUp(userId: string, amountMinor: number) {
  const intent = await createTopupIntent({ userId, market, amountMinor, idempotencyKey: `sd-test-${randomUUID()}` });
  assert.equal((await simulateTopupCapture({ userId, market, topupId: intent.id })).credited, true);
}
async function openStore(owner: Actor, reviewer: Actor, name: string) {
  await publish(owner, `منتج من ${name}`, "90.000");
  const id = randomUUID();
  await db.insert(businessProfiles).values({
    id,
    ownerUserId: owner.id,
    marketId: "JO",
    displayName: name,
    normalizedName: `store-${id}`,
    categoryKey: "OTHER",
    legalName: "Synthetic Store",
    legalForm: "COMPANY",
    verificationStatus: "VERIFIED",
    verifiedAt: new Date(),
    verifiedBy: reviewer.id,
    publicationStatus: "PUBLISHED",
    idempotencyKey: randomUUID(),
  });
  return id;
}
const eventsOf = (storePromotionId: string, eventType: "IMPRESSION" | "ENGAGEMENT") =>
  db.select().from(storePromotionEvents).where(and(eq(storePromotionEvents.storePromotionId, storePromotionId), eq(storePromotionEvents.eventType, eventType)));
const served = async (viewerId: string | undefined, now = new Date()) =>
  (await servingStoreItems("JO", "STORE_BOOST", now, viewerId)).map((item) => item.row.id);

const owner = await account("store-display");
const reviewer = await account("store-display-reviewer");
const businessId = await openStore(owner, reviewer, `متجر الواحة ${run}`);
let storePromotionId = "";

test("SD-01 a store card is counted once per viewer per impression window, not once a day", async () => {
  await topUp(owner.id, 20_000);
  const paid = await payStoreCampaignFromWallet({ actorId: owner.id, market, businessId, productId: STORE_7D, idempotencyKey: `sd-store-${run}` });
  assert.equal(paid.status, "PAID", JSON.stringify(paid));
  const viewer = randomUUID();
  storePromotionId = (await servingStoreItems("JO", "STORE_BOOST", new Date(), viewer)).find((item) => item.row.businessId === businessId)!.row.id;
  const now = new Date();
  await recordStoreEvent(storePromotionId, "STORE_BOOST", viewer, "IMPRESSION", new Date(now.getTime() - 2 * HOUR_MS), market.id);
  await recordStoreEvent(storePromotionId, "STORE_BOOST", viewer, "IMPRESSION", new Date(now.getTime() - 2 * HOUR_MS), market.id);
  await recordStoreEvent(storePromotionId, "STORE_BOOST", viewer, "IMPRESSION", new Date(now.getTime() - HOUR_MS), market.id);
  const mine = (await eventsOf(storePromotionId, "IMPRESSION")).length;
  assert.equal(mine, 2, "two windows, two impressions; the same window twice is one");
});

test("SD-02 a viewer who has seen the store card the capped number of times today is not shown it again", async () => {
  const viewer = randomUUID();
  const now = new Date();
  for (const hoursAgo of [5, 3, 1]) await recordStoreEvent(storePromotionId, "STORE_BOOST", viewer, "IMPRESSION", new Date(now.getTime() - hoursAgo * HOUR_MS), market.id);
  assert.equal((await served(viewer, now)).includes(storePromotionId), false, "capped for this viewer");
  assert.equal((await served(randomUUID(), now)).includes(storePromotionId), true, "another viewer still sees it");
  assert.equal((await served(undefined, now)).includes(storePromotionId), true, "an anonymous visitor still sees it");
  // A day later the cap has passed.
  assert.equal((await served(viewer, new Date(now.getTime() + 24 * HOUR_MS))).includes(storePromotionId), true);
});

test("SD-03 a click on a store card is recorded with its facts and a verdict; a qualified click counts", async () => {
  const viewer = randomUUID();
  const opened = await displayPlacementEngagement({
    placement: "STORE_BOOST",
    promotionId: storePromotionId,
    kind: "STORE",
    market,
    viewerId: viewer,
    click: { ip: "203.0.113.7", userAgent: `sd-agent-${run}` },
  });
  assert.equal(opened.path, `/business/${encodeURIComponent(businessId)}`);
  const clicks = await db.select().from(adClickEvents).where(eq(adClickEvents.promotionId, storePromotionId));
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0]!.businessId, businessId);
  assert.equal(clicks[0]!.listingId, null);
  assert.equal(clicks[0]!.qualified, true);
  assert.notEqual(clicks[0]!.ipHash, "203.0.113.7", "the address is stored only as a hash");
  assert.equal((await eventsOf(storePromotionId, "ENGAGEMENT")).length, 1);
});

test("SD-04 clicks from one address beyond the flood limit are recorded as invalid and not counted", async () => {
  const ip = "198.51.100.23";
  const limit = DEFAULT_IVT_POLICY.maxClicksPerIp!;
  for (let index = 0; index < limit + 2; index++)
    await displayPlacementEngagement({ placement: "STORE_BOOST", promotionId: storePromotionId, kind: "STORE", market, viewerId: randomUUID(), click: { ip, userAgent: `sd-flood-${index}` } });
  const clicks = await db.select().from(adClickEvents).where(eq(adClickEvents.promotionId, storePromotionId));
  const rejected = clicks.filter((click) => !click.qualified);
  assert.equal(rejected.length, 2, "the clicks over the limit are invalid");
  assert.ok(rejected.every((click) => (click.flags as string[]).includes("IP_FLOOD")));
  assert.equal((await eventsOf(storePromotionId, "ENGAGEMENT")).length, 1 + limit, "only qualified clicks are counted");
});

test("SD-05 the database keeps one subject per click", async () => {
  const base = { campaignId: randomUUID(), promotionId: randomUUID(), marketId: "JO", viewerKey: "sd-check" };
  await assert.rejects(db.insert(adClickEvents).values({ ...base, id: randomUUID() }), /one_subject|check/i);
  const listingId = await publish(owner, `منتج آخر ${run}`, "10.000");
  await assert.rejects(db.insert(adClickEvents).values({ ...base, id: randomUUID(), listingId, businessId }), /one_subject|check/i);
});
