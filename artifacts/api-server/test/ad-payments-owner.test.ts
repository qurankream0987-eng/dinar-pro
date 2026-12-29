/** Owner opens paid ads per market with the lawyer's review reference (2026-12-29). Local database only; no provider call. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, marketAudit, pool, users } from "@workspace/db";
import { ownerOpenAdPayments, stopAdPayments } from "../src/lib/arab-markets-open";
import { getCommercialPolicy } from "../src/lib/commercial-policy";
import { assertMarketLegalCapability, assertPlatformPaymentAllowed, ownerOpenPlatformPayments } from "../src/lib/d16-readiness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_SC06_ACCEPTANCE");
const LIVE = { DINAR_DEPLOYMENT_ENV: "production" };
const phone = () => `+96279${Math.floor(1_000_000 + Math.random() * 8_999_999)}`;
const ownerId = randomUUID();
const otherAdminId = randomUUID();
for (const id of [ownerId, otherAdminId])
  await db.insert(users).values({ id, displayName: "مدير تجريبي", role: "ADMIN", normalizedPhone: phone(), passwordHash: "x", activeMarketId: "JO", phoneCountryCode: "+962", accountCountry: "JO", phoneNumber: `079${Math.floor(1_000_000 + Math.random() * 8_999_999)}` } as any);
process.env.OWNER_IDS = ownerId;
after(async () => {
  await pool.end();
});

test("AP-1 before the owner's approval, paid ads stay closed in a live deployment", async () => {
  await assert.rejects(assertPlatformPaymentAllowed("SA", db, LIVE), { code: "MARKET_CAPABILITY_NOT_ENABLED" });
});

test("AP-2 only the owner opens it, and only with a reference", async () => {
  await assert.rejects(ownerOpenPlatformPayments({ actorId: otherAdminId, marketIds: ["SA"], reference: "LAWYER-1" }), { code: "OWNER_REQUIRED" });
  await assert.rejects(ownerOpenPlatformPayments({ actorId: ownerId, marketIds: ["SA"], reference: "مراجعة" }), { code: "REFERENCE_INVALID" });
});

test("AP-3 the owner opens paid ads with a record of who, when and the reference; seller payments stay closed", async () => {
  const result = await ownerOpenAdPayments({ actorId: ownerId, marketIds: ["SA", "AE"], reference: "LAWYER-2026-12-29" });
  assert.deepEqual(result.opened.sort(), ["AE", "SA"]);
  const [row] = await db.select().from(marketAudit).where(and(eq(marketAudit.marketId, "SA"), eq(marketAudit.action, "PLATFORM_PAYMENT_APPROVED")));
  assert.equal(row?.actorId, ownerId, "who");
  assert.ok(row?.createdAt, "when");
  assert.equal(row?.data.lawyerReviewReference, "LAWYER-2026-12-29", "the reference");
  assert.equal((await getCommercialPolicy("SA")).advertisingBillingActivation, "PROVIDER_DIRECT");
  await assertPlatformPaymentAllowed("SA", db, LIVE);
  await assert.rejects(assertMarketLegalCapability("SA", "ELECTRONIC_PAYMENT", db, LIVE), "buyer-to-seller payments keep the full gate");
  const again = await ownerOpenAdPayments({ actorId: ownerId, marketIds: ["SA"], reference: "LAWYER-2026-12-29" });
  assert.deepEqual(again.opened, []);
  assert.deepEqual(again.billingOn, []);
});

test("AP-4 any administrator can stop it; reopening needs the owner again", async () => {
  const result = await stopAdPayments(otherAdminId, ["SA", "AE"]);
  assert.deepEqual(result.stopped.sort(), ["AE", "SA"]);
  assert.deepEqual(result.billingOff.sort(), ["AE", "SA"]);
  assert.equal((await getCommercialPolicy("AE")).advertisingBillingActivation, "DISABLED");
  await assert.rejects(assertPlatformPaymentAllowed("SA", db, LIVE), { code: "MARKET_CAPABILITY_NOT_ENABLED" });
  const again = await ownerOpenAdPayments({ actorId: ownerId, marketIds: ["SA"], reference: "LAWYER-2026-12-30" });
  assert.deepEqual(again.opened, ["SA"]);
  await assertPlatformPaymentAllowed("SA", db, LIVE);
});
