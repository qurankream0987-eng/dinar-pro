/**
 * Batch 1 (2026-12-12) — browser check for P2 (separate, labelled ad unit after the organic page) and
 * P5 (TOP_BAR shown in an active conversation). Real Chromium, the Vite web app, the real API, the
 * disposable DB with the deterministic search fixture. No payment, no provider, no network.
 * Mobile (390) and desktop (1440), Arabic RTL, no horizontal overflow, no overlap, screenshots kept.
 */
import "./local-object-storage";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, unlink } from "node:fs/promises";
import { and, eq } from "drizzle-orm";
import { db, listingPromotions, markets, offers, pool, promotionAttributions, promotionProducts } from "@workspace/db";
import app from "../src/app";
import { actorKey } from "../src/lib/commercial-policy";
import { marketFor } from "../src/lib/markets";
import { searchMarketplaceListingsSplit } from "../src/lib/marketplace-listings";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { idOf, seedSearchFixture } from "./search-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
await seedSearchFixture();
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await pool.end();
});
let ip = 0;
async function req(path: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(`${origin}/api${path}`, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.72.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const raw = await r.text(); let data: any; try { data = JSON.parse(raw); } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
async function register(label: string) {
  const phoneNumber = String(51_234_000 + ((Date.now() + process.pid) % 5_000));
  const s = await req("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await req("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const pw = `B1b-${randomUUID().slice(0, 10)}!`;
  const u = await req("/auth/register", "POST", { displayName: `مستخدم ${label}`, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password: pw, confirmPassword: pw, acceptTerms: true, verificationToken: v.data.verificationToken });
  assert.equal(u.status, 201, u.raw);
  await req("/account/market", "PATCH", { marketId: "JO" }, u.cookie);
  return { cookie: u.cookie, id: u.data.user.id as string };
}

test("BATCH1 browser: organic page then a separate labelled ad unit (P2), and no strip above results that carry an ad; TOP_BAR card in a conversation without one (P5) — 390 and 1440, RTL", async () => {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  // P5 fixture: one running TOP_BAR campaign (no payment: a simulation-captured row, as in top-bar-placement).
  await db.insert(promotionProducts).values({
    id: "b1-tb-product", marketId: "JO", categoryId: null, name: "B1 TB fixture", priceMinor: 6_000, currencyCode: "JOD", durationDays: 7,
    placement: "TOP_BAR", productType: "TOP_BAR_AD", subjectKinds: ["LISTING"],
  } as any).onConflictDoNothing();
  const topBarListing = idOf("هاتف سامسونج جالكسي A55");
  const [offer] = await db.select({ sellerId: offers.sellerId }).from(offers).where(eq(offers.id, topBarListing));
  await db.insert(listingPromotions).values({
    id: randomUUID(), listingId: topBarListing, sellerId: offer!.sellerId, marketId: "JO", productId: "b1-tb-product", productNameSnapshot: "B1 TB fixture",
    categoryIdSnapshot: "electronics", priceMinorSnapshot: 6_000, currencyCodeSnapshot: "JOD", placementSnapshot: "TOP_BAR",
    durationDaysSnapshot: 7, status: "ACTIVE", paymentStatus: "SIMULATION_CAPTURED",
    startsAt: new Date(Date.now() - 86_400_000), expiresAt: new Date(Date.now() + 6 * 86_400_000),
  } as any);
  // P2 fixture: the conversation search lists newest first, so the fixture's paid phone (رقم 29) is
  // already on the organic page (shown there unlabelled). An older phone (رقم 3) is past the first
  // page: a search campaign on it must appear in the separate, labelled ad unit.
  const olderPhone = idOf("هاتف مستعمل رقم 3");
  const [older] = await db.select({ sellerId: offers.sellerId }).from(offers).where(eq(offers.id, olderPhone));
  await db.insert(listingPromotions).values({
    id: `b1-ad-${randomUUID().slice(0, 6)}`, listingId: olderPhone, sellerId: older!.sellerId, marketId: "JO", productId: "sf-product", productNameSnapshot: "SF fixture",
    categoryIdSnapshot: "electronics", priceMinorSnapshot: 2_500, currencyCodeSnapshot: "JOD", placementSnapshot: "SEARCH_AND_CHAT",
    durationDaysSnapshot: 7, status: "ACTIVE", paymentStatus: "SIMULATION_CAPTURED",
    startsAt: new Date(Date.now() - 86_400_000), expiresAt: new Date(Date.now() + 6 * 86_400_000),
  } as any);
  const market = await marketFor({ actor: { activeMarketId: "JO" } });
  const split = await searchMarketplaceListingsSplit(market, { search: "هاتف", conversational: true, limit: 24 });
  console.log("BATCH1_SPLIT", JSON.stringify({ organic: split.organic.length, sponsored: split.sponsored.map((row) => row.id) }));

  const viewer = await register("زائر");
  // The same turn through the API: what the conversation returns (organic, then the ad unit).
  const probeConv = (await req("/ai/conversations", "POST", {}, viewer.cookie)).data.id as string;
  const probe = await fetch(`${origin}/api/ai/conversations/${probeConv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: viewer.cookie }, body: JSON.stringify({ message: "أبحث عن هاتف" }) });
  const complete = (await probe.text()).split("\n").filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return undefined; } }).find((event) => event?.type === "complete");
  const listingsPayload = (complete?.assistantMessage?.blocks ?? []).flatMap((block: any) => (block.payload?.listings ?? []).map((listing: any) => `${listing.id}${listing.isSponsored ? "*" : ""}`));
  console.log("BATCH1_TURN", JSON.stringify({ body: complete?.assistantMessage?.body?.slice(0, 200), listings: listingsPayload }));
  const turnAds = listingsPayload.filter((id: string) => id.endsWith("*")).map((id: string) => id.slice(0, -1));
  assert.ok(turnAds.includes(olderPhone), "the paid listing past the organic page is in the ad unit");
  assert.ok(!listingsPayload.includes(`${idOf("هاتف مستعمل رقم 29")}*`), "a paid listing already on the organic page is not repeated as an ad");
  assert.ok(listingsPayload.slice(-turnAds.length).every((id: string) => id.endsWith("*")), "the ad unit trails the organic results");
  assert.ok(listingsPayload.length <= 24, "one stored result set");
  assert.match(complete.assistantMessage.body, new RegExp(`وجدت ${listingsPayload.length - turnAds.length} (?:عروض|عرضًا) `), "the reply counts organic results only");
  // An ad counts as viewed when it is seen on the screen, never when the server only sends it (2026-12-28).
  const views = async () => (await db.select().from(promotionAttributions).where(and(eq(promotionAttributions.viewerKey, actorKey(viewer.id)), eq(promotionAttributions.eventType, "IMPRESSION")))).map((row) => row.listingId);
  assert.deepEqual(await views(), [], "results that were only sent are not views");
  const web = await startDinarBrowserTestWeb(origin);
  const reportPath = `/tmp/dinar-batch1-${randomUUID()}.json`;
  let runError: unknown;
  try {
    await promisify(execFile)(process.execPath, [`${process.cwd()}/../dinar/test/batch1-ads-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`,
      env: { ...process.env, B1_WEB: web.baseUrl, B1_API: origin, B1_REPORT: reportPath, B1_SHOTS: `${process.env.DINAR_BROWSER_EVIDENCE_DIR ?? `${process.cwd()}/.test-build/browser-evidence`}/batch1-ads`, B1_FIXTURE: JSON.stringify({ viewer, topBarListing, expectAdUnit: turnAds.length > 0, sponsoredIds: turnAds }) },
      timeout: 600_000, maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) { runError = error; } finally { await web.stop(); }
  let report: any;
  try { report = JSON.parse(await readFile(reportPath, "utf8")); await unlink(reportPath); } catch {}
  console.log("BATCH1_BROWSER", JSON.stringify(report));
  if (!report) throw runError ?? new Error("no browser report");
  assert.equal(report.failure, undefined, report.failure);
  assert.deepEqual(report.pageErrors, []);
  const seen = await views();
  assert.ok(seen.includes(topBarListing), "the line above the conversation was seen");
  assert.ok(turnAds.some((id: string) => seen.includes(id)), "a paid result was seen");
  assert.equal(new Set(seen).size <= turnAds.length + 1, true, JSON.stringify(seen));
  assert.deepEqual(report.consoleErrors, []);
  assert.deepEqual(report.externalRequests, []);
  assert.ok(report.checks.length >= 16, JSON.stringify(report.checks));
});
