/**
 * «جاسم روح بِع لي» — the seller's card (DINAR_SALES_AGENT): the state of the service for each product,
 * the limits the seller sets, and the marketer's report. The report is counts and arithmetic on the
 * seller's own rows and public listings: never who a buyer is, what they wrote, or a promised sale.
 */
import { and, count, desc, eq, gte, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { db, demandMatchNotices, listingSalesRules, offers, orders, salesAgentEvents } from "@workspace/db";
import { priceRepresentationOf } from "@workspace/api-zod/listing-pricing";
import { needCoverage, needTokens } from "./demand-normalization";
import { listingViewCounts } from "./listing-views";
import { categoryById, categorySchema } from "./marketplace-categories";
import { listingImages } from "./publication-requirements";
import { QUESTION_LIMIT, salesAgentEnabled, servingSalesCampaigns } from "./sales-agent";
import { storePackageOffers } from "./paid-extras";
import { coverStoreProducts, currentPackage, STORE_PACKAGE_LIMIT } from "./sales-store-package";
import { logger } from "./logger";
import type { marketFor } from "./markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
type OfferRow = typeof offers.$inferSelect;
const DAY_MS = 86_400_000;
const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });

export function assertSalesAgent() {
  if (!salesAgentEnabled()) throw fail(404, "غير متاح", "SALES_AGENT_OFF");
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const price = (minor: number, market: Market) => `${Number((minor / 10 ** market.minorUnitScale).toFixed(market.minorUnitScale))} ${market.currencyCode}`;

/** The middle price of at least three similar public products from other sellers, or nothing. */
async function similarPrice(offer: OfferRow): Promise<number | null> {
  const categoryId = text(offer.data.categoryId);
  const tokens = needTokens(text(offer.data.title));
  if (!categoryId || !tokens.length) return null;
  const rows = await db.select({ data: offers.data, price: offers.unitPriceMinor }).from(offers)
    .where(and(eq(offers.marketId, offer.marketId), eq(offers.status, "PUBLISHED"), ne(offers.sellerId, offer.sellerId), isNotNull(offers.unitPriceMinor), sql`${offers.data} ->> 'categoryId' = ${categoryId}`))
    .orderBy(desc(offers.createdAt)).limit(200);
  const prices = rows.filter((row) => needCoverage(tokens, text(row.data.title)) >= 0.5).map((row) => row.price!).sort((a, b) => a - b);
  return prices.length >= 3 ? prices[Math.floor(prices.length / 2)]! : null;
}

/** What the marketer would change on this product, most useful first. */
export async function marketerAdvice(offer: OfferRow, market: Market, openQuestions = 0): Promise<string[]> {
  const out: string[] = [];
  const photos = listingImages(offer.data).length;
  if (photos < 3) out.push(photos ? `لديك ${photos === 1 ? "صورة واحدة" : "صورتان"}؛ أضف صورًا من زوايا أخرى حتى تصل إلى ثلاث.` : "أضف صورة واضحة للمنتج.");
  const similar = offer.unitPriceMinor === null ? null : await similarPrice(offer);
  if (similar && offer.unitPriceMinor! > similar * 1.15) out.push(`سعرك أعلى من المنتجات المشابهة هنا (أوسطها ${price(similar, market)}). خفّضه أو اذكر ما يميّزه.`);
  if (similar && offer.unitPriceMinor! <= similar) out.push(`سعرك مناسب مقارنة بالمنتجات المشابهة هنا (أوسطها ${price(similar, market)}).`);
  if (text(offer.data.description).length < 80) out.push("الوصف قصير؛ اذكر الحالة والمقاس وما يأتي مع المنتج.");
  const category = text(offer.data.categoryId) ? await categoryById(text(offer.data.categoryId)) : undefined;
  if (category) {
    const known = (offer.data.attributes ?? {}) as Record<string, unknown>;
    const missing = Object.entries(categorySchema(category).attributes).filter(([key]) => known[key] === undefined || known[key] === "").map(([, definition]) => definition.label).slice(0, 3);
    if (missing.length) out.push(`أكمل ما يبحث به المشترون: ${missing.join("، ")}.`);
  }
  if (openQuestions) out.push(`${openQuestions === 1 ? "سأل مشترٍ سؤالًا" : `وصل ${openQuestions} أسئلة`} لم أجد جوابه في بياناتك؛ أضف المعلومات في «شروطك».`);
  return out.slice(0, 5);
}

async function report(offer: OfferRow, since: Date, market: Market) {
  const [events, [notices], sold, views] = await Promise.all([
    db.select({ kind: salesAgentEvents.kind, n: count() }).from(salesAgentEvents).where(and(eq(salesAgentEvents.listingId, offer.id), gte(salesAgentEvents.createdAt, since))).groupBy(salesAgentEvents.kind),
    db.select({ n: count() }).from(demandMatchNotices).where(and(eq(demandMatchNotices.listingId, offer.id), gte(demandMatchNotices.matchedAt, since))),
    db.select({ id: orders.id }).from(orders).where(and(eq(orders.sellerId, offer.sellerId), ne(orders.status, "CANCELLED"), gte(orders.createdAt, since), sql`${orders.data} ->> 'listingId' = ${offer.id}`)),
    listingViewCounts([offer.id], Math.max(1, Math.min(30, Math.ceil((Date.now() - since.getTime()) / DAY_MS)))),
  ]);
  const of = (kind: string) => events.find((row) => row.kind === kind)?.n ?? 0;
  return {
    since: since.toISOString(),
    views: views.get(offer.id) ?? 0,
    shownToSearchers: of("MATCH_SHOWN") + (notices?.n ?? 0),
    questionsAnswered: of("QUESTION_ANSWERED"),
    questionLimit: QUESTION_LIMIT,
    questionsOpen: of("QUESTION_OPEN"),
    offersCountered: of("OFFER_COUNTERED"),
    offersAccepted: of("OFFER_ACCEPTED"),
    orders: sold.length,
    advice: await marketerAdvice(offer, market, of("QUESTION_OPEN")),
  };
}

const rulesView = (rules: typeof listingSalesRules.$inferSelect | undefined, scale: number) => rules
  ? {
      active: rules.active, acceptOrders: rules.acceptOrders,
      lowestPrice: rules.floorMinor === null ? "" : String(rules.floorMinor / 10 ** scale),
      bulkQuantity: rules.bulkQuantity, bulkPercent: rules.bulkDiscountBps === null ? null : rules.bulkDiscountBps / 100,
      deliveryNote: rules.deliveryNote ?? "", notes: rules.notes ?? "",
    }
  : null;

/** The whole-store package: what it covers now, or what can be bought. */
async function storeView(sellerId: string, market: Market) {
  const running = await coverStoreProducts(sellerId, market).catch(async (error) => {
    logger.warn({ event: "store_package_cover_failed", err: error }, "store package not applied yet");
    const current = await currentPackage(sellerId, market.id);
    return current ? { until: current.endsAt, covered: 0 } : null;
  });
  if (running) return { until: running.until.toISOString(), covered: running.covered, limit: STORE_PACKAGE_LIMIT };
  const offers = await storePackageOffers(sellerId, market);
  return offers.length ? { offers, limit: STORE_PACKAGE_LIMIT } : undefined;
}

/** The seller's published products, those with the paid service first. */
export async function salesDesk(sellerId: string, market: Market) {
  const store = await storeView(sellerId, market);
  const rows = await db.select().from(offers).where(and(eq(offers.sellerId, sellerId), eq(offers.marketId, market.id), eq(offers.status, "PUBLISHED"))).orderBy(desc(offers.createdAt)).limit(200);
  const campaigns = await servingSalesCampaigns(rows.map((row) => row.id));
  const shown = [...rows].sort((a, b) => Number(campaigns.has(b.id)) - Number(campaigns.has(a.id))).slice(0, 12);
  const rules = shown.length ? await db.select().from(listingSalesRules).where(inArray(listingSalesRules.listingId, shown.map((row) => row.id))) : [];
  return {
    currency: market.currencyCode,
    ...(store ? { store } : {}),
    items: await Promise.all(shown.map(async (offer) => {
      const campaign = campaigns.get(offer.id);
      return {
        listingId: offer.id,
        title: text(offer.data.title) || "إعلان",
        imageUrl: listingImages(offer.data)[0] ?? null,
        price: offer.unitPriceMinor === null ? null : price(offer.unitPriceMinor, market),
        until: campaign?.expiresAt.toISOString() ?? null,
        rules: rulesView(rules.find((row) => row.listingId === offer.id), market.minorUnitScale),
        report: campaign ? await report(offer, campaign.startsAt, market) : null,
      };
    })),
  };
}

export type SalesRulesInput = { active: boolean; acceptOrders: boolean; lowestPriceMinor: number | null; bulkQuantity: number | null; bulkPercent: number | null; deliveryNote: string; notes: string };

/** The owner's limits for one product. The lowest price must be a real reduction of a published price. */
export async function saveSalesRules(input: { sellerId: string; listingId: string; market: Market; values: SalesRulesInput }) {
  const [offer] = await db.select().from(offers).where(eq(offers.id, input.listingId));
  if (!offer || offer.sellerId !== input.sellerId || offer.marketId !== input.market.id) throw fail(404, "الإعلان غير موجود", "NOT_FOUND");
  const { values } = input;
  if (values.lowestPriceMinor !== null) {
    if (offer.unitPriceMinor === null || priceRepresentationOf(offer) === null) throw fail(400, "ضع سعرًا للمنتج أولًا، ثم حدّد أقل سعر تقبله.", "PRICE_REQUIRED");
    if (values.lowestPriceMinor < 1 || values.lowestPriceMinor > offer.unitPriceMinor) throw fail(400, `أقل سعر تقبله يكون بين صفر وسعر المنتج ${price(offer.unitPriceMinor, input.market)}.`, "LOWEST_PRICE_INVALID");
  }
  if ((values.bulkQuantity === null) !== (values.bulkPercent === null)) throw fail(400, "لخصم الكمية اكتب عدد القطع ونسبة الخصم معًا.", "BULK_INCOMPLETE");
  const set = {
    active: values.active, acceptOrders: values.acceptOrders, floorMinor: values.lowestPriceMinor,
    bulkQuantity: values.bulkQuantity, bulkDiscountBps: values.bulkPercent === null ? null : Math.round(values.bulkPercent * 100),
    deliveryNote: values.deliveryNote || null, notes: values.notes || null, updatedAt: new Date(),
  };
  const [saved] = await db.insert(listingSalesRules).values({ listingId: offer.id, sellerId: input.sellerId, ...set }).onConflictDoUpdate({ target: listingSalesRules.listingId, set: { ...set, sellerId: input.sellerId } }).returning();
  return rulesView(saved, input.market.minorUnitScale);
}
