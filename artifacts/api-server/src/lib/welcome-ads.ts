/**
 * Welcome-screen sponsored cards — the WELCOME placement of the Sponsored Conversation product
 * («إعلان داخل المحادثة»). Not a separate ad engine: candidates are the same serving
 * SPONSORED_RECOMMENDATION campaigns, gated by the same eligibility (published listing, active
 * seller, policy, inventory) and ranked by the same deterministic sponsored score.
 *
 * Rules the server enforces (the client only renders):
 *   - only on the viewer's own conversation while it has no message; never after the first one,
 *     never on an existing conversation, never stored as a message;
 *   - at most `welcomeSponsoredSlots` (≤ 2) cards, chosen once per conversation and returned
 *     unchanged on every later read (typing or refreshing never rotates them);
 *   - the daily cap is per viewer and per ad (ads/ad-audience.ts), never a total of ads per day
 *     (owner decision 2026-12-28);
 *   - market eligibility first; only then, for a viewer who turned interest-based ads ON
 *     (lib/ad-interests.ts), eligible cards are re-ordered by the viewer's own interests and the
 *     matching interest is stored as the card's truthful «why am I seeing this» reason. Interests
 *     never make an ineligible campaign appear. The viewer's own listings are excluded;
 *   - one IMPRESSION attribution per card (placement WELCOME), never billable; dismissal hides
 *     them for that conversation.
 * No eligible campaign → no section at all (never filler).
 */
import { seasonAt } from "./ads/seasons";
import { normalizeSearch } from "../ai/search-context";
import { itemTokens, textMatchesToken, titleRole } from "./arabic-search-terms";
import { areaIn } from "../ai/places";
import { randomUUID } from "node:crypto";
import { and, count, desc, eq, gt, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { aiResultSets, conversations, db, listingPromotions, marketplaceCategories, messages, offers, users, welcomeAdExposures } from "@workspace/db";
import { getCommercialPolicy } from "./commercial-policy";
import { isSponsoredServingEnabled } from "./promotion-policy";
import { formatMinor, isServingCampaign, listingPromotionEligibility, placementTier, rankSponsored, representativeCampaign, rotationTurn, sponsoredScore, type PromotionRow, SPONSORED_LABEL, SERVING_PAYMENT_STATUSES } from "./promotions";
import { jassimAdsEnabled } from "./jassim-ads";
import { mintAttributionToken, recordAttributionEvent } from "./promotion-attribution";
import { interestMatch, interestProfile } from "./ad-interests";
import { adAudienceFor, frequencyCappedPromotions, notFrequencyCapped } from "./ads/ad-audience";
import { listingsStoppedByReview } from "./ads/ad-review-store";
import type { marketFor } from "./markets";
import { seesQuantityPrices } from "./trader-prices";
import { listingPromotedOffer, type PromotedOffer } from "./ads/promoted-offer";
type Market = Awaited<ReturnType<typeof marketFor>>;

/** Campaigns one request weighs. A bound on work, far above any market today; see `soldFirst`. */
const MAX_CANDIDATES = 500;
/**
 * The order in which campaigns are read. Should a market ever run more than the bound, what is left out is
 * what was sold with the least priority, and equals take turns: never simply the older campaign.
 */
const soldFirst = (surface: string, now: Date) => [
  desc(sql`CASE WHEN ${listingPromotions.placementSnapshot} = ${surface} THEN 2 WHEN ${listingPromotions.placementSnapshot} = 'VIP' THEN 1 ELSE 0 END`),
  desc(listingPromotions.priorityWeightSnapshot),
  sql`md5(${`${rotationTurn(now)}:`}::text || ${listingPromotions.id})`,
];

export const WELCOME_PLACEMENT = "WELCOME" as const;

/** The listing's first photo (the cover), or null. Display placements show the product image. */
export function listingImage(data: { imageUrl?: unknown; imageUrls?: unknown }): string | null {
  if (typeof data.imageUrl === "string" && data.imageUrl.trim()) return data.imageUrl;
  const first = Array.isArray(data.imageUrls) ? data.imageUrls.find((item) => typeof item === "string" && item.trim()) : undefined;
  return typeof first === "string" ? first : null;
}

/**
 * The context of the viewer's OWN current conversation (owner-checked): the category of the latest
 * search or result in it. Read for this one request only; never stored, never shared with sellers.
 */
export async function conversationAdContext(viewerId: string | undefined, conversationId: string | undefined): Promise<string | undefined> {
  if (!viewerId || !conversationId) return undefined;
  const [conversation] = await db.select({ owner: conversations.ownerUserId }).from(conversations).where(eq(conversations.id, conversationId));
  if (!conversation || conversation.owner !== viewerId) return undefined;
  const sets = await db.select({ query: aiResultSets.query, resourceIds: aiResultSets.resourceIds }).from(aiResultSets).where(eq(aiResultSets.conversationId, conversationId)).orderBy(desc(aiResultSets.createdAt)).limit(5);
  for (const set of sets) {
    const query = (set.query ?? {}) as { kind?: unknown; categoryId?: unknown };
    if (query.kind === "COMMERCE") continue;
    if (typeof query.categoryId === "string" && query.categoryId) return query.categoryId;
    const ids = (set.resourceIds ?? []).filter((id): id is string => typeof id === "string").slice(0, 5);
    if (!ids.length) continue;
    const rows = await db.select({ data: offers.data }).from(offers).where(inArray(offers.id, ids));
    const category = rows.map((row) => (row.data as { categoryId?: unknown }).categoryId).find((value): value is string => typeof value === "string" && !!value);
    if (category) return category;
  }
  return undefined;
}
export const WELCOME_SOURCE_PLACEMENT = "SPONSORED_RECOMMENDATION" as const;

export type WelcomeCard = {
  slot: number;
  /** 0084: a display card promotes a listing (default) or a store. */
  kind?: "LISTING" | "STORE";
  businessId?: string;
  /** 0122: a store card that shows one of the business's external Connect cards. */
  connectOfferId?: string;
  listingId: string;
  promotionId: string;
  title: string;
  price: string | null;
  currency: string;
  city: string | null;
  imagePath: string | null;
  sellerName: string;
  label: typeof SPONSORED_LABEL;
  path: string;
  /** Truthful «لماذا أرى هذا الإعلان؟»: the viewer's own interest that matched, or the market default. */
  whyShown: string;
  /** Signed attribution token for click engagement + IVT verification when clicked. */
  sponsoredToken?: string;
  /** PR-A7: the listing's own wholesale price or running discount, read from the server now. */
  offer?: PromotedOffer;
};
export type WelcomeAds = {
  cards: WelcomeCard[];
  context?: "CONVERSATION" | "MARKET";
  reason?: "NOT_EMPTY" | "NOT_OWNER" | "DISMISSED" | "NO_ELIGIBLE" | "DISABLED" | "HIDDEN" | "NO_CATEGORY_CONTEXT" | "OUT_OF_SEASON" | "SUBSCRIBER";
};

async function whyShownText(reason: string | null | undefined): Promise<string> {
  if (reason?.startsWith("CATEGORY:")) {
    const [row] = await db.select({ label: marketplaceCategories.label }).from(marketplaceCategories).where(eq(marketplaceCategories.id, reason.slice(9)));
    if (row) return `لأنك تهتم بـ«${row.label}»`;
  }
  if (reason?.startsWith("TERM:")) return `لأنك بحثت عن «${reason.slice(5)}»`;
  return "إعلان عام في سوقك";
}

async function cardsFor(market: Market, rows: { slot: number; listingId: string; promotionId: string; personalizationReason?: string | null }[], viewerUserId?: string, resultSetId?: string, now?: Date): Promise<WelcomeCard[]> {
  if (!rows.length) return [];
  const why = new Map<string, string>();
  for (const row of rows) why.set(row.listingId, await whyShownText(row.personalizationReason));
  const listing = await db
    .select({ offer: offers, sellerName: users.displayName })
    .from(offers)
    .innerJoin(users, eq(users.id, offers.sellerId))
    .where(inArray(offers.id, rows.map((row) => row.listingId)));
  const byId = new Map(listing.map((row) => [row.offer.id, row]));
  const out: WelcomeCard[] = [];
  for (const row of rows) {
    const found = byId.get(row.listingId);
    // A listing that stopped being published since it was chosen is simply not shown.
    if (!found || found.offer.status !== "PUBLISHED") continue;
    const data = found.offer.data as { title?: string; imageUrl?: string; imageUrls?: unknown; city?: string };
    const sponsoredToken = viewerUserId
      ? await mintAttributionToken({
          promotionId: row.promotionId,
          listingId: row.listingId,
          placement: WELCOME_PLACEMENT,
          resultSetId,
          marketId: market.id,
          viewerUserId,
          now,
        }).catch(() => undefined)
      : undefined;
    const offer = listingPromotedOffer(found.offer, market, seesQuantityPrices(found.offer.sellerId) ? null : "DISCOUNT");
    out.push({
      slot: row.slot,
      listingId: row.listingId,
      promotionId: row.promotionId,
      title: String(data.title ?? "").slice(0, 120),
      price: found.offer.unitPriceMinor == null ? null : formatMinor(found.offer.unitPriceMinor, market.minorUnitScale),
      currency: market.currencyCode,
      city: data.city ? String(data.city).slice(0, 60) : null,
      imagePath: listingImage(data),
      sellerName: found.sellerName.slice(0, 60),
      label: SPONSORED_LABEL,
      path: `/listings/${row.listingId}`,
      whyShown: why.get(row.listingId) ?? "إعلان عام في سوقك",
      ...(sponsoredToken ? { sponsoredToken } : {}),
      ...(offer ? { offer } : {}),
    });
  }
  return out;
}

/**
 * `welcomeKey`: the empty conversation's id when one exists, otherwise the client's nonce for the
 * new-conversation screen (kept for that screen only, so a refresh returns the same cards).
 */
export async function welcomeSponsoredCards(input: { actorId: string; welcomeKey: string; conversationId?: string; market: Market; now?: Date }): Promise<WelcomeAds> {
  const now = input.now ?? new Date();
  if (!isSponsoredServingEnabled()) return { cards: [], reason: "DISABLED" };
  // The subscriber's own «all ads» switch; then the viewer's own switch, before any campaign: hiding a
  // kind of ad hides it everywhere.
  const audience = await adAudienceFor(input.actorId, input.market.id, WELCOME_SOURCE_PLACEMENT);
  if (!audience.allowed) return { cards: [], reason: audience.reason };
  if (input.conversationId) {
    const [conversation] = await db.select({ owner: conversations.ownerUserId }).from(conversations).where(eq(conversations.id, input.conversationId));
    if (!conversation || conversation.owner !== input.actorId) return { cards: [], reason: "NOT_OWNER" };
    const [messageCount] = await db.select({ n: count() }).from(messages).where(eq(messages.conversationId, input.conversationId));
    if ((messageCount?.n ?? 0) > 0) return { cards: [], reason: "NOT_EMPTY" };
  }
  // A key that already belongs to a started conversation never shows welcome cards again.
  const [startedByKey] = await db.select({ n: count() }).from(messages).where(eq(messages.conversationId, input.welcomeKey));
  if ((startedByKey?.n ?? 0) > 0) return { cards: [], reason: "NOT_EMPTY" };

  // Already chosen for this conversation: the same cards (or none, once dismissed).
  const ownKey = and(eq(welcomeAdExposures.userId, input.actorId), eq(welcomeAdExposures.welcomeKey, input.welcomeKey));
  const existing = await db.select().from(welcomeAdExposures).where(ownKey);
  if (existing.length) {
    if (existing.some((row) => row.dismissedAt)) return { cards: [], reason: "DISMISSED" };
    return { cards: await cardsFor(input.market, existing.sort((a, b) => a.slot - b.slot), input.actorId, `welcome:${input.welcomeKey}`, existing[0]?.shownAt ?? now) };
  }

  const policy = await getCommercialPolicy(input.market.id);
  // Owner decision 2026-11-27: up to three cards («إعلانات مميزة لك»); the policy sets the number.
  const slots = Math.min(3, policy.welcomeSponsoredSlots);
  if (slots <= 0) return { cards: [], reason: "DISABLED" };

  const campaigns = (await db
    .select()
    .from(listingPromotions)
    .where(and(
      eq(listingPromotions.marketId, input.market.id),
      eq(listingPromotions.status, "ACTIVE"),
      eq(listingPromotions.placementSnapshot, WELCOME_SOURCE_PLACEMENT),
      inArray(listingPromotions.paymentStatus, [...SERVING_PAYMENT_STATUSES]),
      lte(listingPromotions.startsAt, now),
      gt(listingPromotions.expiresAt, now),
      // The viewer's own campaigns and capped ones are left out before the limit, not after it.
      ne(listingPromotions.sellerId, input.actorId),
      notFrequencyCapped(input.actorId, now),
    ))
    .orderBy(...soldFirst(WELCOME_SOURCE_PLACEMENT, now))
    .limit(MAX_CANDIDATES)).filter((row) => isServingCampaign(row, now) && row.sellerId !== input.actorId);
  // Frequency cap: a campaign already shown to this viewer enough times today waits for tomorrow.
  const welcomeCapped = await frequencyCappedPromotions(input.actorId, campaigns.map((row) => row.id), now);
  campaigns.splice(0, campaigns.length, ...campaigns.filter((row) => !welcomeCapped.has(row.id)));
  if (!campaigns.length) return { cards: [], reason: "NO_ELIGIBLE" };
  const listings = await db
    .select({ offer: offers, sellerStatus: users.status })
    .from(offers)
    .innerJoin(users, eq(users.id, offers.sellerId))
    .where(inArray(offers.id, [...new Set(campaigns.map((row) => row.listingId))]));
  // A listing whose creative is still under review is not served. A listing with no review row
  // keeps the behaviour it had before reviews existed.
  const stopped = await listingsStoppedByReview(listings.map((row) => row.offer.id));
  const profile = await interestProfile(input.actorId, now);
  const scored: { id: string; listingId: string; promotionId: string; score: number; reason: string | null }[] = [];
  for (const row of listings) {
    const eligible = await listingPromotionEligibility(row.offer, row.sellerStatus, input.market);
    if (!eligible.ok) continue;
    if (stopped.has(row.offer.id)) continue;
    const campaign = campaigns.find((item) => item.listingId === row.offer.id)!;
    const data = row.offer.data as { title?: string; description?: string; tags?: string[]; categoryId?: string };
    const match = interestMatch(profile, {
      categoryId: data.categoryId ?? null,
      text: [data.title, data.description, ...(Array.isArray(data.tags) ? data.tags : [])].filter(Boolean).join(" "),
    });
    scored.push({
      id: row.offer.id,
      listingId: row.offer.id,
      promotionId: campaign.id,
      reason: match.reason,
      score: (1 + 3 * match.boost) * sponsoredScore({
        organicIndex: 0,
        priorityWeight: campaign.priorityWeightSnapshot,
        unitChargeMinor: campaign.unitChargeMinorSnapshot,
        minorUnitScale: input.market.minorUnitScale,
        hasImage: Boolean((row.offer.data as { imageUrl?: string }).imageUrl),
        descriptionLength: String((row.offer.data as { description?: string }).description ?? "").length,
      }),
    });
  }
  const chosen = rankSponsored(scored, slots).map((item, index) => ({ slot: index + 1, listingId: item.listingId, promotionId: item.promotionId, personalizationReason: item.reason }));
  if (!chosen.length) return { cards: [], reason: "NO_ELIGIBLE" };
  // The unique (conversation, slot) index makes a concurrent first read choose once.
  const inserted = await db
    .insert(welcomeAdExposures)
    .values(chosen.map((item) => ({ id: randomUUID(), userId: input.actorId, welcomeKey: input.welcomeKey, conversationId: input.conversationId ?? null, marketId: input.market.id, ...item, shownAt: now })))
    .onConflictDoNothing()
    .returning();
  if (inserted.length !== chosen.length) {
    const winners = await db.select().from(welcomeAdExposures).where(ownKey);
    return { cards: await cardsFor(input.market, winners.sort((a, b) => a.slot - b.slot), input.actorId, `welcome:${input.welcomeKey}`, winners[0]?.shownAt ?? now) };
  }
  for (const item of chosen)
    await recordAttributionEvent({ promotionId: item.promotionId, listingId: item.listingId, placement: WELCOME_SOURCE_PLACEMENT, recordedPlacement: WELCOME_PLACEMENT, market: input.market, viewerUserId: input.actorId, eventType: "IMPRESSION", resultSetId: `welcome:${input.welcomeKey}` });
  return { cards: await cardsFor(input.market, chosen, input.actorId, `welcome:${input.welcomeKey}`, now) };
}

export async function dismissWelcomeCards(input: { actorId: string; welcomeKey: string; now?: Date }) {
  const result = await db
    .update(welcomeAdExposures)
    .set({ dismissedAt: input.now ?? new Date() })
    .where(and(eq(welcomeAdExposures.welcomeKey, input.welcomeKey), eq(welcomeAdExposures.userId, input.actorId), isNull(welcomeAdExposures.dismissedAt)))
    .returning({ id: welcomeAdExposures.id });
  return { dismissed: result.length };
}

/**
 * Jassim Ads Phase 1 (behind DINAR_JASSIM_ADS): display placements around the conversation —
 * the welcome hero carousel (paid VIP campaigns) and the desktop sidebar card (paid FEATURED or
 * VIP campaigns). Owner decision 2026-11-27: visible to signed-out visitors too, so selection is by
 * market and the same public-visibility gates as search; interests only order equal ads, and only for a
 * viewer who turned them on. The viewer's own listings are excluded when signed in. Nothing is persisted or charged here (no exposure rows, no
 * billable events); every card carries the sponsored label. Served only where sponsored
 * placements serve at all (`isSponsoredServingEnabled`: simulation in development/test, or Whop when live).
 */
// 0084: HERO/SIDEBAR are also explicit placements (HERO_BANNER, SIDEBAR_AD) and accept stores.
// P5 (Batch 1, 2026-12-12): TOP_BAR (0090) is the strip above an open conversation — one card, only
// from TOP_BAR campaigns, market-wide like HERO. No new table or price: the catalog rows and the
// delivery rows already accept TOP_BAR; until now it was sellable but never served.
export const DISPLAY_PLACEMENTS = {
  HERO: { sources: ["VIP", "HERO"], max: 5 },
  SIDEBAR: { sources: ["FEATURED", "VIP", "SIDEBAR"], max: 3 },
  TOP_BAR: { sources: ["TOP_BAR"], max: 1 },
  // The shared sponsored shelf inside the conversation (owner decision 2026-12-13): one surface,
  // four shapes. The tile count and the shape come from `lib/ads/shelf.ts`; the sources are the
  // placements the catalog sells. A placement not listed here has no surface and is not sold.
  STORE_BOOST: { sources: ["STORE_BOOST"], max: 2 },
  FEATURED_STORE: { sources: ["FEATURED_STORE"], max: 1 },
  CATEGORY_SPONSORSHIP: { sources: ["CATEGORY_SPONSORSHIP"], max: 3 },
  SEASONAL: { sources: ["SEASONAL"], max: 2 },
} as const;
export type DisplayPlacement = keyof typeof DISPLAY_PLACEMENTS;

/** The category of the results a viewer is looking at (visitors have no stored conversation to read). */
async function shownCategory(marketId: string, ids: string[] = []): Promise<string | undefined> {
  if (!ids.length) return undefined;
  const rows = await db.select({ id: offers.id, data: offers.data }).from(offers).where(and(inArray(offers.id, ids), eq(offers.marketId, marketId), eq(offers.status, "PUBLISHED")));
  const first = ids.map((id) => rows.find((row) => row.id === id)).find((row) => typeof row?.data.categoryId === "string");
  return first ? String(first.data.categoryId) : undefined;
}

/**
 * Hero carousel and sidebar card. Eligibility (published, active seller, policy, stock) and a
 * deterministic score decide; payment alone never shows an ad. Between ads sold the same, the one that
 * suits the viewer better is first: the words of the search (its brand and model), the city named in the
 * search, then the interests of a viewer who turned interest-based ads on. The place saved in the account
 * is never read here: its notice promises that it is not used for ads. With a context category (what the
 * viewer is searching or asking about) only ads of that category are shown — none rather than an
 * unrelated one — and stores (which have no single category) are left out.
 */
export async function displayPlacementCards(input: { placement: DisplayPlacement; market: Market; viewerId?: string; categoryId?: string; conversationId?: string; search?: string; shownIds?: string[]; resultsOnScreen?: boolean; now?: Date }): Promise<WelcomeAds> {
  const now = input.now ?? new Date();
  const shownIds = new Set(input.shownIds ?? []);
  // The strip above the conversation follows the words of the current search, or shows nothing.
  const words = input.search ? itemTokens(normalizeSearch(input.search).split(/\s+/u).filter(Boolean)) : [];
  // The sidebar follows what the viewer is looking at in their own conversation (when there is one).
  const contextCategory =
    input.categoryId ??
    (input.placement === "SIDEBAR" || input.placement === "CATEGORY_SPONSORSHIP" ? (await conversationAdContext(input.viewerId, input.conversationId)) ??
        // Products shown by other ads are no sign of what the viewer looks at; only results are.
        (input.resultsOnScreen ? await shownCategory(input.market.id, input.shownIds) : undefined) : undefined);
  // With words searched for, every space is about that thing (headphones are no answer to a laptop). Results
  // with no words follow their category; «أخرى» is no category at all, so nothing is shown there.
  const looking = words.length > 0 || Boolean(input.resultsOnScreen);
  const resultsCategory = looking && !words.length ? contextCategory ?? (await shownCategory(input.market.id, input.shownIds)) : undefined;
  const related = (categoryId: string | undefined, title: string) =>
    words.length ? titleRole(normalizeSearch(title), words) === "ITEM" : Boolean(resultsCategory) && resultsCategory !== "other" && categoryId === resultsCategory;
  input = { ...input, categoryId: looking && input.placement !== "CATEGORY_SPONSORSHIP" ? undefined : contextCategory };
  if (!jassimAdsEnabled() || !isSponsoredServingEnabled()) return { cards: [], reason: "DISABLED" };
  // A category sponsor is shown only to a viewer who is in that category; with no category in view
  // there is nothing to sponsor, so nothing is shown (never an unrelated category's sponsor).
  if (input.placement === "CATEGORY_SPONSORSHIP" && !input.categoryId) return { cards: [], reason: "NO_CATEGORY_CONTEXT" };
  // A seasonal banner is shown only while a season of the registry runs in this market.
  if (input.placement === "SEASONAL" && !seasonAt(input.market.id, now)) return { cards: [], reason: "OUT_OF_SEASON" };
  // The viewer's own switch comes before the campaign query, so a paid campaign can never
  // override it, and hiding one placement leaves the others exactly as they were.
  // A paid subscriber who turned ads off sees none on any placement.
  const audience = await adAudienceFor(input.viewerId, input.market.id, input.placement);
  if (!audience.allowed) return { cards: [], reason: audience.reason };
  const spec = DISPLAY_PLACEMENTS[input.placement];
  const campaigns = (await db
    .select()
    .from(listingPromotions)
    .where(and(
      eq(listingPromotions.marketId, input.market.id),
      eq(listingPromotions.status, "ACTIVE"),
      inArray(listingPromotions.placementSnapshot, [...spec.sources]),
      inArray(listingPromotions.paymentStatus, [...SERVING_PAYMENT_STATUSES]),
      lte(listingPromotions.startsAt, now),
      gt(listingPromotions.expiresAt, now),
      // Left out before the limit, not after it: the viewer's own campaigns, Product Boost (never
      // on a display placement) and campaigns this viewer has already seen enough today.
      input.viewerId ? ne(listingPromotions.sellerId, input.viewerId) : undefined,
      ne(listingPromotions.productTypeSnapshot, "PRODUCT_BOOST"),
      notFrequencyCapped(input.viewerId, now),
    ))
    .orderBy(...soldFirst(input.placement, now))
    .limit(MAX_CANDIDATES)).filter((row) =>
      isServingCampaign(row, now) && row.sellerId !== input.viewerId &&
      // Product Boost is served only in the labelled search and recommendation slots. A legacy row
      // stored on FEATURED before 0101 is never shown on a display placement (the sidebar).
      row.productTypeSnapshot !== "PRODUCT_BOOST");
  const displayCapped = await frequencyCappedPromotions(input.viewerId, campaigns.map((row) => row.id), now);
  campaigns.splice(0, campaigns.length, ...campaigns.filter((row) => !displayCapped.has(row.id)));
  // Empty for a visitor and for anyone who has not turned interest-based ads on.
  const interests = input.viewerId ? await interestProfile(input.viewerId, now) : undefined;
  const city = input.search ? areaIn(input.market.id, input.search)?.city : undefined;
  const suits = (title: string, text: string, listing?: { categoryId?: string; city?: string }) => {
    const named = normalizeSearch(title);
    const interest = interests ? interestMatch(interests, { categoryId: listing?.categoryId ?? null, text }) : { boost: 0, reason: null };
    // In whole steps, so ads that suit about the same still take turns.
    const fit = 10 * words.filter((word) => textMatchesToken(named, word)).length + (city && listing?.city && normalizeSearch(listing.city) === normalizeSearch(city) ? 5 : 0) + Math.ceil(interest.boost * 2);
    return { fit, reason: interest.reason };
  };
  const soldAs = (campaign: Pick<PromotionRow, "placementSnapshot" | "priorityWeightSnapshot">, unitChargeMinor: number | null, hasImage: boolean, descriptionLength: number) => {
    const paid = { organicIndex: 0, priorityWeight: campaign.priorityWeightSnapshot, unitChargeMinor, minorUnitScale: input.market.minorUnitScale };
    return {
      tier: placementTier(campaign.placementSnapshot, input.placement),
      sold: sponsoredScore({ ...paid, hasImage: false, descriptionLength: 0 }),
      score: sponsoredScore({ ...paid, hasImage, descriptionLength }),
    };
  };
  const scored: { id: string; kind: "LISTING" | "STORE"; listingId: string; promotionId: string; tier: number; sold: number; fit: number; score: number; reason: string | null }[] = [];
  const listings = campaigns.length
    ? await db
        .select({ offer: offers, sellerStatus: users.status })
        .from(offers)
        .innerJoin(users, eq(users.id, offers.sellerId))
        .where(inArray(offers.id, [...new Set(campaigns.map((row) => row.listingId))]))
    : [];
  const stopped = await listingsStoppedByReview(listings.map((row) => row.offer.id));
  for (const { offer } of listings) {
    if (stopped.has(offer.id)) continue;
    // Already in the results on screen: the same product is never shown a second time as an ad.
    if (shownIds.has(offer.id)) continue;
    const data = offer.data as { title?: string; description?: string; categoryId?: string; city?: string; imageUrl?: string; imageUrls?: unknown };
    if (words.length && !related(undefined, String(data.title ?? ""))) continue;
    // Hero and sidebar show the product image: a listing without a photo is not shown there.
    if (!listingImage(data)) continue;
    const campaign = representativeCampaign(campaigns, offer.id, input.placement);
    if (!campaign) continue;
    scored.push({
      id: `l:${offer.id}`,
      kind: "LISTING",
      listingId: offer.id,
      promotionId: campaign.id,
      ...soldAs(campaign, campaign.unitChargeMinorSnapshot, Boolean(data.imageUrl), String(data.description ?? "").length),
      ...suits(String(data.title ?? ""), [data.title, data.description].filter(Boolean).join(" "), data),
    });
  }
  const { servingStoreItems } = await import("./promotion-campaigns");
  const stores = input.categoryId || looking ? [] : await servingStoreItems(input.market.id, input.placement, now, input.viewerId);
  for (const { row, profile } of stores)
    scored.push({
      id: `s:${row.businessId}`,
      kind: "STORE",
      listingId: row.businessId,
      promotionId: row.id,
      ...soldAs(row, null, false, profile.description.length),
      ...suits("", profile.description),
    });
  if (!scored.length) return { cards: [], context: contextCategory ? "CONVERSATION" : "MARKET", reason: "NO_ELIGIBLE" };
  // In order, until the space is full: only the ads about to be shown pay for the full eligibility check.
  const chosen: typeof scored = [];
  for (const item of rankSponsored(scored, scored.length, now)) {
    if (chosen.length === spec.max) break;
    if (item.kind === "LISTING") {
      const { offer, sellerStatus } = listings.find((row) => row.offer.id === item.listingId)!;
      const eligible = await listingPromotionEligibility(offer, sellerStatus, input.market);
      if (!eligible.ok) continue;
      if (looking && !related(eligible.categoryId, String(offer.data.title ?? ""))) continue;
      if (input.categoryId && eligible.categoryId !== input.categoryId) continue;
    }
    chosen.push(item);
  }
  if (!chosen.length) return { cards: [], reason: "NO_ELIGIBLE" };
  const listingCards = await cardsFor(input.market, chosen.flatMap((item, index) => (item.kind === "LISTING" ? [{ slot: index + 1, listingId: item.listingId, promotionId: item.promotionId, personalizationReason: item.reason }] : [])));
  const cards: WelcomeCard[] = [];
  for (const [index, item] of chosen.entries()) {
    if (item.kind === "LISTING") {
      const card = listingCards.find((c) => c.slot === index + 1);
      if (!card) continue;
      cards.push({ ...card, kind: "LISTING" });
    } else {
      const store = stores.find((s) => s.row.id === item.promotionId)!;
      // A Connect card: the business's external product, its verified price from the business's own
      // source; no external image. The click opens the business on Jassim, where it is bought.
      const connect = store.connectCard;
      cards.push({
        slot: index + 1,
        kind: "STORE",
        businessId: store.profile.id,
        listingId: store.profile.id,
        promotionId: store.row.id,
        whyShown: await whyShownText(item.reason),
        title: (connect?.title ?? store.profile.displayName).slice(0, 120),
        price: connect ? formatMinor(connect.priceMinor, input.market.minorUnitScale) : null,
        currency: connect?.currencyCode ?? input.market.currencyCode,
        ...(connect ? { connectOfferId: connect.offerId } : {}),
        city: null,
        imagePath: store.imagePath,
        sellerName: store.profile.displayName.slice(0, 60),
        label: SPONSORED_LABEL,
        path: `/business/${encodeURIComponent(store.profile.id)}`,
      });
    }
  }
  const context = contextCategory ? "CONVERSATION" as const : "MARKET" as const;
  return cards.length ? { cards: cards.map((card, index) => ({ ...card, slot: index + 1 })), context } : { cards: [], context, reason: "NO_ELIGIBLE" };
}

/** The live campaign a display card names, in this market and on a space it was sold for; otherwise 404. */
async function displayedCampaign(input: { placement: DisplayPlacement; promotionId: string; market: Market }) {
  const [campaign] = await db.select().from(listingPromotions).where(eq(listingPromotions.id, input.promotionId));
  if (
    !campaign ||
    campaign.marketId !== input.market.id ||
    campaign.productTypeSnapshot === "PRODUCT_BOOST" ||
    !(DISPLAY_PLACEMENTS[input.placement].sources as readonly string[]).includes(campaign.placementSnapshot) ||
    !isServingCampaign(campaign, new Date())
  )
    throw Object.assign(new Error("الإعلان غير موجود"), { status: 404, expose: true });
  return campaign;
}

/**
 * A display card was really seen (owner decision 2026-12-28): the page reports it when the ad's turn has
 * come and it is on the screen, never when it is only served. Counted once per viewer, space and window,
 * and never charged. A visitor's view of a product ad has no viewer to count, as before.
 */
export async function displayPlacementImpression(input: { placement: DisplayPlacement; promotionId: string; kind: "LISTING" | "STORE"; market: Market; viewerId?: string }) {
  if (input.kind === "STORE") {
    const { storeImpression } = await import("./promotion-campaigns");
    await storeImpression(input.promotionId, input.viewerId, { marketId: input.market.id, placement: input.placement });
    return { ok: true };
  }
  const campaign = await displayedCampaign(input);
  if (input.viewerId && campaign.sellerId !== input.viewerId)
    await recordAttributionEvent({ promotionId: campaign.id, listingId: campaign.listingId, placement: campaign.placementSnapshot, recordedPlacement: input.placement, market: input.market, viewerUserId: input.viewerId, eventType: "IMPRESSION" });
  return { ok: true };
}

/** A click on a display card: an opened ad, recorded once per viewer and window. */
export async function displayPlacementEngagement(input: {
  placement: DisplayPlacement;
  promotionId: string;
  kind: "LISTING" | "STORE";
  market: Market;
  viewerId?: string;
  /** The click's own facts, hashed before storage; used only to decide whether it qualifies. */
  click?: { ip?: string | null; userAgent?: string | null };
  /** Not a new click: the visitor who clicked this ad has now signed in, so an order can be traced to it. */
  resumed?: boolean;
}) {
  if (input.kind === "STORE") {
    const { storeEngagement } = await import("./promotion-campaigns");
    return storeEngagement(input.promotionId, input.viewerId, { marketId: input.market.id, placement: input.placement }, input.click, input.resumed);
  }
  const campaign = await displayedCampaign(input);
  const path = `/listings/${encodeURIComponent(campaign.listingId)}`;
  if (input.viewerId && campaign.sellerId === input.viewerId) return { path };
  // Every click is recorded with its facts and a verdict first. A rejected click is stored, not
  // counted, and never charged: only qualified clicks enter attribution and campaign totals.
  const { recordAdClick, visitorClicked } = await import("./ads/ad-click-store");
  const verdict = input.resumed ? { qualified: await visitorClicked(campaign.id, input.click) } : await recordAdClick({
    campaignId: campaign.campaignId ?? campaign.id,
    promotionId: campaign.id,
    listingId: campaign.listingId,
    marketId: campaign.marketId,
    viewerId: input.viewerId,
    ip: input.click?.ip ?? null,
    userAgent: input.click?.userAgent ?? null,
  }).catch(() => ({ qualified: false, flags: ["UNRECORDED"] }));
  if (input.viewerId && verdict.qualified)
    await recordAttributionEvent({ promotionId: campaign.id, listingId: campaign.listingId, placement: campaign.placementSnapshot, recordedPlacement: input.placement, market: input.market, viewerUserId: input.viewerId, eventType: "ENGAGEMENT", kind: "DETAIL_OPENED" }).catch(() => undefined);
  return { path };
}
