/**
 * Acceptance only (lib/sandbox-payments.ts): nine demo products of one demo seller, each running a different
 * ad, and twenty-four plain ones, so the owner can see how every ad looks. Every title starts with «تجريبي», every picture says so.
 *
 *   - Added once, at the first start that has no demo seller. Never on a deployment that is not staging with
 *     Whop's Sandbox.
 *   - A labelled search ad follows a full page of ordinary results and never repeats one of them, so the plain
 *     headphones fill that page: «سماعات» then shows the VIP and the featured one with their label.
 *   - No money was paid for these ads: their payment reference belongs to the provider key «demo-fixture».
 *   - An admin removes them all with «احذف المنتجات التجريبية» and brings them back with «أضف المنتجات
 *     التجريبية». Removing archives the products and ends their ads; nothing else is touched.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { birdCampaigns, birdExposures, db, listingPromotions, markets, offers, promotionCampaigns, promotionProducts, users } from "@workspace/db";
import { quoteBirdPrice } from "./ads/bird-pricing";
import { DEMO_PHOTOS } from "./demo-market-photos";
import { categoryIsRestricted, listMarketplaceCategories } from "./marketplace-categories";
import { ObjectStorageService } from "./objectStorage";
import { sandboxPaymentsEnabled } from "./sandbox-payments";
import { logger } from "./logger";

export const DEMO_SELLER_ID = "demo-market-seller";
const PROVIDER_KEY = "demo-fixture";
const DAYS = 30;
/** A toll-free form, so no private person's number is ever shown. */
const PHONE = { country: "+962", number: "80000000" };

type Ad = { type: string; placement: string; label: string; jod: number };
const FEATURED: Ad = { type: "FEATURED_LISTING", placement: "FEATURED", label: "إعلان مميز", jod: 9 };
const HERO: Ad = { type: "HERO_BANNER", placement: "HERO", label: "الإعلان الرئيسي", jod: 1 };
const SIDEBAR: Ad = { type: "SIDEBAR_AD", placement: "SIDEBAR", label: "الإعلان الجانبي", jod: 1 };

type Demo = { key: string; photo: keyof typeof DEMO_PHOTOS; title: string; about: string; category: string; jod: number; ads: Ad[]; bird?: boolean };
export const DEMO_PRODUCTS: readonly Demo[] = [
  { key: "featured", photo: "headphones", title: "سماعات رياضية", about: "خفيفة وثابتة أثناء الحركة.", category: "electronics", jod: 35, ads: [FEATURED] },
  { key: "vip", photo: "headphones", title: "سماعات لاسلكية", about: "عزل للضجيج وبطارية طويلة.", category: "electronics", jod: 25, ads: [{ type: "VIP_LISTING", placement: "VIP", label: "VIP أول النتائج", jod: 6 }] },
  { key: "sofa", photo: "sofa", title: "كنبة ثلاثية", about: "قماش مريح بلون هادئ.", category: "furniture", jod: 180, ads: [{ type: "REFRESH_LISTING", placement: "REFRESH", label: "إعادة نشر", jod: 1 }] },
  { key: "bike", photo: "bike", title: "دراجة هوائية", about: "هيكل خفيف وسبع سرعات.", category: "sports", jod: 95, ads: [HERO, SIDEBAR] },
  { key: "camera", photo: "camera", title: "كاميرا تصوير", about: "مع عدسة وحقيبة.", category: "electronics", jod: 240, ads: [{ type: "TOP_BAR_AD", placement: "TOP_BAR", label: "شريط المنتجات المروّجة", jod: 1 }] },
  { key: "perfume", photo: "perfume", title: "عطر يومي", about: "رائحة خفيفة تدوم.", category: "beauty", jod: 15, ads: [], bird: true },
  { key: "shoes", photo: "shoes", title: "حذاء رياضي", about: "مناسب للمشي اليومي.", category: "fashion", jod: 28, ads: [{ type: "DEMAND_CAPTURE", placement: "DEMAND", label: "جاسم روح بِع لي", jod: 12 }] },
  { key: "laptop", photo: "laptop", title: "لابتوب للدراسة", about: "ذاكرة 16 وشاشة 14 بوصة.", category: "electronics", jod: 320, ads: [{ type: "PRODUCT_BOOST", placement: "PRODUCT_BOOST", label: "ترويج منتج", jod: 1 }] },
  { key: "chair", photo: "table", title: "كرسي خشبي", about: "بلا إعلان، للمقارنة بالنتائج العادية.", category: "furniture", jod: 22, ads: [] },
];
/** Enough plain headphones to fill a page of results, so the advertised ones show in the labelled ad unit. */
const PLAIN = 36;
const LISTINGS: readonly Demo[] = [
  ...DEMO_PRODUCTS,
  ...Array.from({ length: PLAIN }, (_, index): Demo => ({
    key: `plain-${index + 1}`, photo: index % 2 && index < 24 ? "watch" : "headphones", title: `${index % 2 && index < 24 ? "ساعة مع سماعات" : "سماعات عادية"} ${index + 1}`,
    about: "بلا إعلان.", category: "electronics", jod: 10 + index, ads: [],
  })),
];
export const DEMO_COUNT = LISTINGS.length;
const idOf = (key: string) => `demo-market-${key}`;
const IDS = LISTINGS.map((row) => idOf(row.key));
const photoPath = (photo: string) => `/objects/listing-photos/${DEMO_SELLER_ID}/${photo}.webp`;

export async function storePhotos() {
  const storage = new ObjectStorageService();
  for (const [name, body] of Object.entries(DEMO_PHOTOS)) {
    await storage.saveObjectEntityFromBuffer(photoPath(name), Buffer.from(body, "base64"), "image/webp");
    await storage.trySetObjectEntityAclPolicy(photoPath(name), { owner: DEMO_SELLER_ID, visibility: "public" });
  }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const lock = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('demo-market'))`);

export const DEMO_CITY = { city: "عمان", area: "الجبيهة" };
type DemoListing = { id: string; photo: keyof typeof DEMO_PHOTOS; title: string; about: string; category: string; jod: number; fulfilment: "PICKUP" | "DELIVERY"; sellerId: string; sellerName: string };
/** One published demo listing's row: its title and description say it is a demo. */
export async function demoListing(tx: Tx, market: typeof markets.$inferSelect, demo: DemoListing, now: Date, createdAt = now, known?: Awaited<ReturnType<typeof listMarketplaceCategories>>) {
  const categories = known ?? (await listMarketplaceCategories(false, tx)).filter((row) => !categoryIsRestricted(market, row));
  const category = categories.find((row) => row.id === demo.category) ?? categories.find((row) => row.id === "other") ?? categories[0]!;
  return {
    status: "PUBLISHED", unitPriceMinor: Math.round(demo.jod * 10 ** market.minorUnitScale), pricingMode: "FIXED", inventoryMode: "UNLIMITED", availableQuantity: null, createdAt, updatedAt: now,
    data: {
      id: demo.id, title: `تجريبي — ${demo.title}`, description: demo.about,
      category: category.label, categoryId: category.id, ...DEMO_CITY, attributes: {}, unitPrice: String(demo.jod), currency: market.currencyCode, pricingMode: "FIXED",
      inventoryMode: "UNLIMITED", availableQuantity: null, reservedQuantity: 0, fulfilmentType: demo.fulfilment, sellerName: demo.sellerName, sellerId: demo.sellerId,
      rating: 0, reviewCount: 0, imageUrl: photoPath(demo.photo), contactSharing: { phone: true, whatsapp: false, grantedAt: now.toISOString() },
      status: "PUBLISHED", createdAt: createdAt.toISOString(), demo: true,
    },
  };
}

async function endAds(tx: Tx, now: Date) {
  await tx.update(listingPromotions).set({ status: "CANCELLED", endedAt: now, updatedAt: now })
    .where(and(eq(listingPromotions.sellerId, DEMO_SELLER_ID), inArray(listingPromotions.status, ["ACTIVE", "PAUSED"])));
  const birds = await tx.update(birdCampaigns).set({ status: "ENDED", updatedAt: now })
    .where(and(eq(birdCampaigns.sellerId, DEMO_SELLER_ID), inArray(birdCampaigns.status, ["ACTIVE", "PAUSED", "EXHAUSTED"]))).returning({ id: birdCampaigns.id });
  if (birds.length)
    await tx.update(birdExposures).set({ endedAt: now, endReason: "CAMPAIGN_ENDED" }).where(and(inArray(birdExposures.birdCampaignId, birds.map((row) => row.id)), isNull(birdExposures.endedAt)));
  await tx.update(promotionCampaigns).set({ status: "ENDED", updatedAt: now }).where(and(eq(promotionCampaigns.sellerId, DEMO_SELLER_ID), eq(promotionCampaigns.status, "ACTIVE")));
}

/** Adds (or brings back) the demo products and starts their ads again for thirty days. */
export async function addDemoMarket(marketId = "JO", now = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<number> {
  if (!sandboxPaymentsEnabled(env)) return 0;
  await storePhotos();
  return db.transaction(async (tx) => {
    await lock(tx);
    const [market] = await tx.select().from(markets).where(eq(markets.id, marketId));
    if (!market || market.currencyCode !== "JOD") return 0;
    const scale = 10 ** market.minorUnitScale;
    const categories = (await listMarketplaceCategories(false, tx)).filter((row) => !categoryIsRestricted(market, row));
    const fallback = categories.find((row) => row.id === "other") ?? categories[0];
    if (!fallback) return 0;
    await tx.insert(users).values({
      // Not a password hash: nobody can sign in as the demo seller.
      id: DEMO_SELLER_ID, displayName: "متجر تجريبي", phoneCountryCode: PHONE.country, phoneNumber: PHONE.number, normalizedPhone: `${PHONE.country}${PHONE.number}`,
      accountCountry: marketId, activeMarketId: marketId, passwordHash: `disabled:${randomBytes(24).toString("hex")}`, ...DEMO_CITY,
    }).onConflictDoNothing();
    await endAds(tx, now);
    const expiresAt = new Date(now.getTime() + DAYS * 86_400_000);
    const paid = () => ({ paymentProviderKey: PROVIDER_KEY, paymentReference: `demo-${randomUUID()}`, paymentStatus: "PROVIDER_PAID" as const });
    for (const demo of LISTINGS) {
      // The ordinary order starts with the newest, so the plain ones come first and the ads show as ads.
      const createdAt = demo.key.startsWith("plain-") ? now : new Date(now.getTime() - 86_400_000);
      const category = categories.find((row) => row.id === demo.category) ?? fallback;
      const listingId = idOf(demo.key);
      const values = await demoListing(tx, market, { id: listingId, photo: demo.photo, title: demo.title, category: demo.category, jod: demo.jod, fulfilment: "PICKUP", sellerId: DEMO_SELLER_ID, sellerName: "متجر تجريبي", about: `${demo.about} منتج تجريبي لعرض شكل الإعلانات فقط، وليس للبيع.` }, now, createdAt, categories);
      await tx.insert(offers).values({ id: listingId, sellerId: DEMO_SELLER_ID, marketId, ...values }).onConflictDoUpdate({ target: offers.id, set: values });

      for (const ad of demo.ads) {
        const scoped = ["VIP", "REFRESH"].includes(ad.placement);
        let [product] = await tx.select().from(promotionProducts).where(and(
          eq(promotionProducts.marketId, marketId), eq(promotionProducts.productType, ad.type), eq(promotionProducts.placement, ad.placement), eq(promotionProducts.chargingMode, "FIXED"),
          scoped ? eq(promotionProducts.categoryId, category.id) : or(isNull(promotionProducts.categoryId), eq(promotionProducts.categoryId, category.id)),
        )).limit(1);
        // A placement with no approved price gets a disabled row: shown here, never on sale.
        if (!product)
          [product] = await tx.insert(promotionProducts).values({
            id: `demo-ad-${ad.placement.toLowerCase()}-${marketId.toLowerCase()}${scoped ? `-${category.id}` : ""}`, marketId, categoryId: scoped ? category.id : null, name: `${ad.label} (تجريبي)`,
            productType: ad.type, placement: ad.placement, durationDays: DAYS, currencyCode: market.currencyCode, priceMinor: Math.round(ad.jod * scale), enabled: false,
          }).returning();
        await tx.insert(listingPromotions).values({
          id: randomUUID(), listingId, sellerId: DEMO_SELLER_ID, marketId, productId: product!.id, productNameSnapshot: product!.name, categoryIdSnapshot: category.id,
          priceMinorSnapshot: product!.priceMinor, currencyCodeSnapshot: market.currencyCode, placementSnapshot: ad.placement, durationDaysSnapshot: DAYS, productTypeSnapshot: ad.type,
          priorityWeightSnapshot: product!.priorityWeight, status: "ACTIVE", paymentMode: "PROVIDER_LIVE", paymentSource: "PROVIDER_DIRECT", ...paid(), startsAt: now, expiresAt,
        });
      }

      if (demo.bird) {
        const quote = quoteBirdPrice(DAYS * 24 * 60);
        const campaignId = randomUUID();
        await tx.insert(promotionCampaigns).values({
          id: campaignId, sellerId: DEMO_SELLER_ID, marketId, subjectKind: "LISTING", listingId, currencyCode: quote.currencyCode, totalMinor: quote.totalMinor, itemsCount: 1,
          status: "ACTIVE", ...paid(), idempotencyKey: `demo:${campaignId}`,
        });
        await tx.insert(birdCampaigns).values({
          id: randomUUID(), sellerId: DEMO_SELLER_ID, marketId, listingId, campaignId, status: "ACTIVE", mechanic: "SINGLE_QUESTION",
          rules: { stages: [{ prompt: "ما اسم المساعد الذي يتكلم معك هنا؟", answers: ["جاسم", "jassim"], hint: "اسمه في أعلى المحادثة." }] },
          rewardKind: "COUPON", rewardLabel: "قسيمة تجريبية بلا قيمة", inventoryTotal: 1000, maxAttempts: 3, durationMinutes: DAYS * 24 * 60,
          priceMinor: quote.totalMinor, priceCurrency: quote.currencyCode, pricingVersion: quote.policyVersion, priceBreakdown: quote, startsAt: now, endsAt: expiresAt,
        });
      }
    }
    return DEMO_COUNT;
  });
}

/** Archives every demo product and ends its ads. */
export async function removeDemoMarket(now = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    await lock(tx);
    await endAds(tx, now);
    const rows = await tx.update(offers).set({ status: "ARCHIVED", updatedAt: now })
      .where(and(eq(offers.sellerId, DEMO_SELLER_ID), inArray(offers.id, IDS), eq(offers.status, "PUBLISHED"))).returning({ id: offers.id });
    return rows.length;
  });
}

/** At start: adds them once. After an admin removed them the seller row remains, so they stay removed. */
export async function ensureDemoMarket(env: NodeJS.ProcessEnv = process.env) {
  if (!sandboxPaymentsEnabled(env)) return;
  try {
    const [seller] = await db.select({ id: users.id }).from(users).where(eq(users.id, DEMO_SELLER_ID));
    if (seller) {
      // Rows added while the ordinary order began with the oldest: the advertised ones move behind the plain ones.
      await db.execute(sql`UPDATE ${offers} o SET created_at = p.first - interval '1 day'
        FROM (SELECT min(created_at) AS first FROM ${offers} WHERE seller_id = ${DEMO_SELLER_ID} AND id LIKE 'demo-market-plain-%') p
        WHERE o.seller_id = ${DEMO_SELLER_ID} AND o.id LIKE 'demo-market-%' AND o.id NOT LIKE 'demo-market-plain-%' AND o.created_at >= p.first`);
      return;
    }
    logger.info({ event: "demo_market_added", products: await addDemoMarket("JO", new Date(), env) }, "Demo products added");
  } catch (error) {
    logger.warn({ event: "demo_market_failed", reason: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "Demo products were not added");
  }
}
