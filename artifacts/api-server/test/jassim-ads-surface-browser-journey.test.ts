/**
 * Jassim Ads + Admin Review Queue + Bird Staff Stats — Real Browser Journey (Playwright Chromium).
 * Exercises the newly wired UI surfaces end-to-end against Vite + real Express API + disposable PostgreSQL:
 *  1. The home screen shows one banner; an active conversation shows the campaign above the thread with «مُموَّل» label.
 *  2. Viewer opens «إعدادات إعلاناتي» -> ADS_PREFERENCES card renders all 12 placement toggles in RTL;
 *     toggling HERO hides both and persists across page reload (live refresh on GET /ai/conversations/:id).
 *  3. Seller asks «ما خيارات الترويج المتاحة؟» -> ADS_OPTIONS card; «جاسم روح بيع لي» -> ADS_GO_SELL card;
 *     «روّج منتجي» -> ADS_CAMPAIGN card inside PromotionSurface (RTL, overflow-free at 320/390/1280px).
 *  4. Delegated store employee («business.bird.stats») asks «إحصاءات حملات جاسم الطائر» -> STAFF_STATS card
 *     renders in BirdSurface with aggregate counts only (zero budget/winner PII).
 *  5. Admin opens /admin/promotions -> CreativeReviewQueue lists SUBMITTED creative, starts review, and approves it.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import path from "node:path";
import { readFile, unlink } from "node:fs/promises";
import { and, eq } from "drizzle-orm";
import { adCreativeReviews, businessOperatingProfiles, businessProfiles, conversations, db, listingPromotions, markets, messages, offers, pool, promotionProducts, users } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { seedApprovedAdCatalog } from "../src/lib/ads/approved-catalog";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { applyAdReviewEvent, emptyAdReview } from "../src/lib/ads/moderation";
import { recordCreativeSubmission } from "../src/lib/ads/ad-review-store";
import { approveBirdCampaign, createBirdDraft, grantBirdStaff, updateBirdCampaign } from "../src/lib/ads/jassim-bird";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
delete process.env.DINAR_ADS_WALLET_PROVIDER;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.closeAllConnections?.();
  server.close();
  await pool.end();
});

let ipn = 300;
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(`${origin}/api${p}`, {
    method,
    headers: {
      "content-type": "application/json",
      origin,
      "X-Forwarded-For": `198.19.${(ipn >> 8) & 255}.${ipn++ & 255}`,
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await r.text();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}

type Actor = { id: string; cookie: string; phone: string };
const phoneBase = 55_670_000 + (process.pid % 5_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", {
    challengeId: s.data.challengeId,
    code: s.data.developmentCode,
  });
  const password = `AdsUi-${randomUUID().slice(0, 10)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `AdsUI ${label}`,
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
  return { id: c.data.user.id, cookie: c.cookie, phone: `+965${phoneNumber}` };
}

async function publish(seller: Actor, title: string) {
  const photo = await uploadListingPhoto(`${origin}/api`, seller.cookie);
  const created = await request(
    "/listings",
    "POST",
    {
      title,
      description: `${title} بحالة ممتازة مع الضمان`,
      category: "إلكترونيات",
      categoryId: "electronics",
      area: "خلدا",
      city: "عمان",
      attributes: { condition: "جديد" },
      unitPrice: "45.000",
      inventoryMode: "LIMITED",
      availableQuantity: 4,
      fulfilmentType: "PICKUP",
      imageUrl: photo,
      imageUrls: [],
      contactSharing: { phone: true, whatsapp: false },
      paymentMethods: ["CASH_DIRECT"],
    },
    seller.cookie,
  );
  assert.equal(created.status, 201, created.raw);
  await db
    .update(offers)
    .set({ data: { ...(created.data as Record<string, unknown>), imageUrl: photo, imageUrls: [photo] } })
    .where(eq(offers.id, created.data.id));
  return created.data.id as string;
}

await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
await seedApprovedAdCatalog({ marketCode: "JO" });
const market = await marketFor({ actor: { activeMarketId: "JO" } });

test("ADS-SURFACE-BROWSER: home banner, PromotionSurface (ADS_*), Bird STAFF_STATS, and Admin CreativeReviewQueue", async () => {
  const seller = await account("seller");
  const viewer = await account("viewer");
  const staff = await account("staff");
  const admin = await account("admin");
  await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));

  const heroTitle = `سماعة هيرو متصفح ${randomUUID().slice(0, 4)}`;
  const heroListingId = await publish(seller, heroTitle);
  const reviewListingId = await publish(seller, `كاميرا مراجعة متصفح ${randomUUID().slice(0, 4)}`);

  // 1. Seed an active HERO campaign for seller's first listing
  const [heroProd] = await db
    .select()
    .from(promotionProducts)
    .where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.placement, "HERO")));
  assert.ok(heroProd);
  const now = new Date();
  await db.insert(listingPromotions).values({
    id: randomUUID(),
    listingId: heroListingId,
    sellerId: seller.id,
    marketId: "JO",
    productId: heroProd.id,
    productNameSnapshot: heroProd.name,
    categoryIdSnapshot: "electronics",
    priceMinorSnapshot: heroProd.priceMinor,
    currencyCodeSnapshot: "JOD",
    placementSnapshot: "HERO",
    productTypeSnapshot: heroProd.productType,
    durationDaysSnapshot: 3,
    status: "ACTIVE",
    paymentStatus: "SIMULATION_CAPTURED",
    startsAt: new Date(now.getTime() - 60_000),
    expiresAt: new Date(now.getTime() + 3 * 86_400_000),
  } as any);

  // The sidebar's product, and a person whose conversations go back weeks.
  const side = await account("sidebar");
  const sideTitle = `ساعة شريط ${randomUUID().slice(0, 4)}`;
  const sideListingId = await publish(seller, sideTitle);
  const [sideProd] = await db
    .select()
    .from(promotionProducts)
    .where(and(eq(promotionProducts.marketId, "JO"), eq(promotionProducts.placement, "SIDEBAR")));
  assert.ok(sideProd);
  await db.insert(listingPromotions).values({
    id: randomUUID(), listingId: sideListingId, sellerId: seller.id, marketId: "JO", productId: sideProd.id,
    productNameSnapshot: sideProd.name, categoryIdSnapshot: "electronics", priceMinorSnapshot: sideProd.priceMinor,
    currencyCodeSnapshot: "JOD", placementSnapshot: "SIDEBAR", productTypeSnapshot: sideProd.productType,
    durationDaysSnapshot: 7, status: "ACTIVE", paymentStatus: "SIMULATION_CAPTURED",
    startsAt: new Date(now.getTime() - 60_000), expiresAt: new Date(now.getTime() + 7 * 86_400_000),
  } as any);
  const sideChats: Record<string, string> = {};
  for (const [name, days] of [["اليوم", 0], ["أمس", 1], ["قبل أيام", 4], ["قديمة", 20]] as const) {
    const id = (await request("/ai/conversations", "POST", {}, side.cookie)).data.id as string;
    sideChats[name] = id;
    const at = new Date(now.getTime() - days * 86_400_000);
    await db.insert(messages).values({ id: randomUUID(), conversationId: id, senderId: side.id, actor: "USER", contentType: "TEXT", body: `محادثة ${name}`, createdAt: at });
    await db.update(conversations).set({ title: `محادثة ${name}`, updatedAt: at, lastMessageAt: at } as any).where(eq(conversations.id, id));
  }

  // 2. Submit a creative review for reviewListingId
  const submitted = applyAdReviewEvent(emptyAdReview(reviewListingId), {
    type: "SUBMIT",
    actorId: seller.id,
    actorRole: "ADVERTISER",
    creative: {
      title: "كاميرا احترافية للمراجعة",
      body: "عدسة واضحة مع ضمان",
      destinationUrl: `https://dinar.app/listings/${reviewListingId}`,
      placement: "SEARCH_AND_CHAT",
    },
  });
  assert.equal(submitted.status, "APPLIED");
  if (submitted.status === "APPLIED") {
    await recordCreativeSubmission({ listingId: reviewListingId, advertiserId: seller.id, review: submitted.review });
  }

  // 3. Create an active Bird campaign & grant staff stats permission (paused right after so automatic bird strip doesn't distract viewer)
  const topup = await createTopupIntent({ userId: seller.id, market, amountMinor: 20_000, idempotencyKey: `ui-top-${randomUUID()}` });
  await simulateTopupCapture({ userId: seller.id, market, topupId: topup.id });
  const biz = await request(
    "/business/profiles",
    "POST",
    { displayName: `متجر واجهة الإعلانات ${randomUUID().slice(0, 5)}`, categoryKey: "OTHER", idempotencyKey: randomUUID() },
    seller.cookie,
  );
  assert.equal(biz.status, 201, biz.raw);
  const d2BusinessId = biz.data.business.id as string;
  await db.insert(businessOperatingProfiles).values({
    id: randomUUID(),
    d2BusinessId,
    ownerUserId: seller.id,
    marketId: "JO",
    businessType: "SHOP",
    displayName: "متجر واجهة الإعلانات",
    status: "ACTIVE",
  });
  await grantBirdStaff({ ownerId: seller.id, market, phone: staff.phone });

  const birdDraft = await createBirdDraft({ actorId: seller.id, market, listingId: heroListingId });
  await updateBirdCampaign({
    actorId: seller.id,
    id: birdDraft.id,
    patch: {
      rules: { stages: [{ prompt: "ما اسم المتجر؟", answers: ["جاسم"] }] },
      rewardKind: "COUPON",
      rewardLabel: "خصم 20%",
      inventoryTotal: 5,
      durationMinutes: 24 * 60,
    },
  });
  const birdApproved = await approveBirdCampaign({ actorId: seller.id, market, id: birdDraft.id });
  assert.equal(birdApproved.status, "ACTIVE");

  const web = await startDinarBrowserTestWeb(origin);
  const resultPath = path.join(tmpdir(), `dinar-ads-surface-${randomUUID()}.json`);
  let browserError: unknown;
  try {
    await promisify(execFile)(process.execPath, [`${process.cwd()}/../dinar/test/jassim-ads-surface-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`,
      env: {
        ...process.env,
        ADS_UI_WEB: web.baseUrl,
        ADS_UI_API: origin,
        ADS_UI_RESULT: resultPath,
        ADS_UI_FIXTURE: JSON.stringify({
          seller,
          viewer,
          staff,
          admin,
          heroTitle,
          reviewListingId,
          side,
          sideTitle,
          sideListingId,
          sideChats,
        }),
      },
      timeout: 600_000,
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch (err) {
    browserError = err;
  } finally {
    await web.stop();
  }

  let report: any;
  try {
    report = JSON.parse(await readFile(resultPath, "utf8"));
    await unlink(resultPath);
  } catch {
    report = undefined;
  }
  console.log("ADS_SURFACE_BROWSER", JSON.stringify(report));
  if (browserError && !report) throw browserError;
  assert.equal(report.failure, undefined, report.failure);
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.consoleErrors, []);
  assert.deepEqual(report.externalRequests, []);
  assert.equal(report.horizontalOverflow, 0);

  // Confirm DB holds APPROVED state from Admin browser interaction
  const [reviewRow] = await db.select().from(adCreativeReviews).where(eq(adCreativeReviews.listingId, reviewListingId));
  assert.equal(reviewRow?.state, "APPROVED");
});
