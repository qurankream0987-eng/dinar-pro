/**
 * Smart store cards — server side (brief: docs/design/SMART-STORE-CARDS-BRIEF.md, section 6).
 *
 * - Cards are built only from persisted data: today Jassim's own published listings.
 * - The server stores every card it issues; events from the browser are applied to the server's own
 *   copy, in revision order (a stale revision is refused and the current card is returned).
 * - The quote is computed here from the card's server-issued prices. The browser's arithmetic is a
 *   preview at most. Checkout re-prices from the listing anyway (persisted state is the authority).
 * - The primary action never completes a purchase: «add to cart» adds the listings to Jassim's cart
 *   at server prices; payment and orders keep their own flow.
 */
import { assertCartAvailable } from "./commerce-mode";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { CardEvent, SmartStoreCard, type SmartMoney, type SmartSection } from "@workspace/api-zod/smart-store-card";
import { businessOperatingProfiles, businessProfiles, conversations, db, smartStoreCards } from "@workspace/db";
import { storeThemeOf } from "./store-theme";
import { searchMarketplaceListings } from "./marketplace-listings";
import { addMarketplaceCartItem } from "./marketplace-cart";
import { formatMinorAmount, scaleOfCurrency } from "./commercial-policy";
import type { ListingRecord } from "./dinar-data";
import { classifyVertical, composeCard, type Subject } from "./card-engine";
import { offeredGroups, priceSelection, type PricedSelection } from "./product-options";
import type { ListingOptions } from "@workspace/api-zod/product-options";

type Market = Parameters<typeof searchMarketplaceListings>[0];
const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });
const QUOTE_TTL_MS = 15 * 60_000;

export function money(minor: number, currency: string, market: { currencyCode: string; minorUnitScale: number }): SmartMoney {
  const scale = scaleOfCurrency(currency, market) ?? market.minorUnitScale;
  return { minor, currency, scale, label: formatMinorAmount(minor, scale, currency) };
}

function priceMinor(listing: ListingRecord, market: { currencyCode: string; minorUnitScale: number }) {
  if (listing.unitPrice === null || !/^\d+(?:\.\d+)?$/.test(listing.unitPrice)) return undefined;
  const scale = scaleOfCurrency(listing.currency, market) ?? market.minorUnitScale;
  const [whole, fraction = ""] = listing.unitPrice.split(".");
  return Number(whole) * 10 ** scale + Number((fraction + "0".repeat(scale)).slice(0, scale) || "0");
}

function media(url: string | undefined, alt: string) {
  return url && /^(?:https:\/\/|\/)[^\s"'<>]+$/.test(url) ? { url, alt: alt.slice(0, 200) || "صورة المنتج", kind: "IMAGE" as const } : undefined;
}

// ─── Quote (pure) ───────────────────────────────────────────────────────────────────────────────

/**
 * The total from the card's own server-issued prices:
 *  - a PRODUCT_DETAIL: the selected priced variant (or the product price) + selected deltas, × quantity;
 *  - otherwise a BUNDLE_BUILDER: the filled slots;
 *  - otherwise a PRODUCT_GRID: the selected available products.
 * Returns undefined when nothing is priced (no total is shown rather than a guessed one).
 */
export function computeQuote(card: SmartStoreCard, now = new Date()): SmartStoreCard["quote"] {
  const lines: { label: string; amount: SmartMoney }[] = [];
  const detail = card.sections.find((section) => section.kind === "PRODUCT_DETAIL") as Extract<SmartSection, { kind: "PRODUCT_DETAIL" }> | undefined;
  const bundle = card.sections.find((section) => section.kind === "BUNDLE_BUILDER") as Extract<SmartSection, { kind: "BUNDLE_BUILDER" }> | undefined;
  const grid = card.sections.find((section) => section.kind === "PRODUCT_GRID") as Extract<SmartSection, { kind: "PRODUCT_GRID" }> | undefined;
  let quantity = 1;
  if (detail) {
    let base = detail.price;
    let baseLabel = detail.title;
    for (const section of card.sections) {
      if (section.kind === "VARIANT_PICKER") {
        const chosen = section.options.find((option) => option.selected);
        if (!chosen) continue;
        if (section.style === "STEPPER") quantity = Math.max(1, Math.min(99, Number(chosen.label) || 1));
        else if (chosen.price) { base = chosen.price; baseLabel = `${detail.title} (${chosen.label})`; }
        else if (chosen.delta) lines.push({ label: chosen.label, amount: chosen.delta });
      }
      if (section.kind === "CUSTOMIZER") for (const option of section.options) if (option.selected && option.delta) lines.push({ label: option.label, amount: option.delta });
    }
    lines.unshift({ label: baseLabel, amount: base });
  } else if (bundle) {
    for (const slot of bundle.slots) if (slot.item) lines.push({ label: slot.item.title, amount: slot.item.price });
  } else if (grid) {
    for (const product of grid.products) if (product.selected && product.available) lines.push({ label: product.title, amount: product.price });
  }
  if (!lines.length) return undefined;
  const currency = lines[0]!.amount.currency;
  if (lines.some((line) => line.amount.currency !== currency)) return undefined; // never add different currencies
  const scale = lines[0]!.amount.scale;
  const total = lines.reduce((sum, line) => sum + line.amount.minor, 0) * quantity;
  return {
    total: { minor: total, currency, scale, label: formatMinorAmount(total, scale, currency) },
    lines: quantity > 1 ? [...lines, { label: `× ${quantity}`, amount: { minor: 0, currency, scale, label: `× ${quantity}` } }] : lines,
    // Final only for Jassim's own listings; a merchant system or website confirms its own price.
    final: card.store.mode === "SELL_INSIDE_JASSIM",
    expiresAt: new Date(now.getTime() + QUOTE_TTL_MS).toISOString(),
  };
}

// ─── Events (pure) ──────────────────────────────────────────────────────────────────────────────

/** Applies one event to the server's copy. Unknown ids change nothing (refused by the caller). */
export function applyCardEvent(card: SmartStoreCard, event: CardEvent): { card: SmartStoreCard; changed: boolean } {
  const next: SmartStoreCard = structuredClone(card);
  let changed = false;
  const sections = next.sections;
  switch (event.type) {
    case "SELECT_TAB":
      for (const section of sections) if (section.kind === "CATEGORY_TABS" && section.tabs.some((tab) => tab.id === event.tabId)) {
        section.tabs.forEach((tab) => (tab.selected = tab.id === event.tabId));
        changed = true;
      }
      break;
    case "SELECT_PRODUCT":
      for (const section of sections) if (section.kind === "PRODUCT_GRID") {
        const product = section.products.find((item) => item.id === event.productId);
        if (product?.available) { product.selected = !product.selected; changed = true; }
      }
      break;
    case "SELECT_OPTION":
      for (const section of sections) {
        if (section.kind === "VARIANT_PICKER" && section.groupId === event.groupId && section.style !== "STEPPER") {
          const option = section.options.find((item) => item.id === event.optionId);
          if (option?.available && event.selected) { section.options.forEach((item) => (item.selected = item.id === event.optionId)); changed = true; }
        }
        if (section.kind === "CUSTOMIZER" && section.groupId === event.groupId) {
          const option = section.options.find((item) => item.id === event.optionId);
          if (!option) continue;
          // An out-of-stock value is never chosen; a group's maximum is never exceeded.
          if (event.selected && option.available === false) continue;
          if (event.selected && section.multi && section.max !== undefined && !option.selected && section.options.filter((item) => item.selected).length >= section.max) continue;
          // A single choice is changed by choosing another option, never emptied.
          if (!section.multi && !event.selected) continue;
          if (section.multi) option.selected = event.selected;
          else section.options.forEach((item) => (item.selected = item.id === event.optionId && event.selected));
          changed = true;
        }
      }
      break;
    case "SET_QUANTITY":
      for (const section of sections) if (section.kind === "VARIANT_PICKER" && section.style === "STEPPER" && event.quantity >= 1) {
        section.options = [{ id: `q${event.quantity}`, label: String(event.quantity), available: true, selected: true }];
        changed = true;
      }
      break;
    case "FILL_SLOT": {
      const source = sections.flatMap((section) => (section.kind === "PRODUCT_GRID" ? section.products.filter((item) => item.available) : []));
      const product = source.find((item) => item.id === event.productId);
      for (const section of sections) if (section.kind === "BUNDLE_BUILDER" && product) {
        const slot = section.slots.find((item) => item.slotId === event.slotId);
        if (slot) { slot.item = { id: product.id, title: product.title, price: product.price, media: product.media }; changed = true; }
      }
      break;
    }
    case "REFINE_REMOVE":
      for (const section of sections) if (section.kind === "UNDERSTOOD_REQUEST") {
        const before = section.chips.length;
        section.chips = section.chips.filter((chip) => chip.id !== event.chipId);
        changed ||= section.chips.length !== before;
      }
      next.sections = sections.filter((section) => section.kind !== "UNDERSTOOD_REQUEST" || section.chips.length > 0);
      break;
    default:
      break;
  }
  if (!changed) return { card, changed: false };
  next.revision = card.revision + 1;
  next.quote = computeQuote(next);
  // The stage is re-projected from the new selection, so it always matches the options and the quote.
  return { card: composeCard(next), changed: true };
}

// ─── Building from Jassim's own listings ────────────────────────────────────────────────────────

/** One published listing → a product card; several → a grid card (one store per card). */
export async function buildCardFromListings(market: Market, listingIds: readonly string[], understood: readonly string[] = [], subject?: Subject): Promise<SmartStoreCard> {
  const listings = (await searchMarketplaceListings(market, { search: "", allowedIds: [...listingIds], limit: Math.min(listingIds.length, 24) })) as ListingRecord[];
  if (!listings.length) throw fail(404, "لا توجد منتجات منشورة مطابقة", "LISTING_NOT_FOUND");
  const seller = listings[0]!.sellerId;
  const own = listings.filter((listing) => listing.sellerId === seller);
  const priced = own.map((listing) => ({ listing, minor: priceMinor(listing, market) }));
  const sections: SmartSection[] = [];
  if (understood.length) sections.push({ kind: "UNDERSTOOD_REQUEST", chips: understood.slice(0, 8).map((label, index) => ({ id: `u${index}`, label: label.slice(0, 60) })) });
  if (own.length === 1 && priced[0]!.minor !== undefined) {
    const listing = own[0]!;
    const gallery = [listing.imageUrl, ...(listing.imageUrls ?? [])].map((url) => media(url, listing.title)).filter((item): item is NonNullable<typeof item> => Boolean(item));
    if (gallery.length) sections.push({ kind: "HERO_GALLERY", media: gallery.slice(0, 12) });
    sections.push({
      kind: "PRODUCT_DETAIL",
      productId: listing.id,
      title: listing.title.slice(0, 160),
      subtitle: listing.description?.slice(0, 300) || undefined,
      price: money(priced[0]!.minor!, listing.currency, market),
      // Ratings only from the store's own persisted reviews.
      ...(listing.reviewCount > 0 ? { rating: { value: Math.min(5, Math.max(0, listing.rating)), count: listing.reviewCount } } : {}),
      media: [],
    });
    sections.push(...optionSectionsFor(listing.options, listing.currency, market, classifyVertical([listing]) === "FOOD"));
    sections.push({ kind: "VARIANT_PICKER", groupId: "qty", label: "الكمية", style: "STEPPER", options: [{ id: "q1", label: "1", available: true, selected: true }] });
    const attributes = Object.entries(listing.attributes ?? {}).slice(0, 16).map(([label, value]) => ({ label: label.slice(0, 40), value: String(value).slice(0, 80) })).filter((row) => row.label && row.value);
    if (attributes.length) sections.push({ kind: "SPECS", rows: attributes });
  } else {
    const products = priced
      .filter((entry) => entry.minor !== undefined)
      .map(({ listing, minor }) => ({
        id: listing.id,
        title: listing.title.slice(0, 120),
        price: money(minor!, listing.currency, market),
        media: media(listing.imageUrl, listing.title) ?? { url: "/smart-store/fixtures/generic.svg", alt: listing.title.slice(0, 200) || "منتج", kind: "IMAGE" as const, illustrative: true },
        available: listing.availableQuantity === null || listing.availableQuantity - listing.reservedQuantity > 0,
      }));
    if (!products.length) throw fail(409, "لا توجد منتجات بسعر منشور", "LISTING_NOT_PRICED");
    sections.push({ kind: "PRODUCT_GRID", products });
  }
  // A verified business of this seller in this market makes it a business; anyone else is an
  // individual selling their own items — no business profile or Connect is required to sell.
  const [business] = await db
    .select({ id: businessProfiles.id })
    .from(businessProfiles)
    .where(and(eq(businessProfiles.ownerUserId, seller), eq(businessProfiles.marketId, market.id), eq(businessProfiles.verificationStatus, "VERIFIED")))
    .limit(1);
  // The owner's chosen store colours (store-theme.ts) travel with every card of that store.
  const [operating] = business
    ? await db
        .select({ profile: businessOperatingProfiles.profile })
        .from(businessOperatingProfiles)
        .where(and(eq(businessOperatingProfiles.d2BusinessId, business.id), eq(businessOperatingProfiles.marketId, market.id)))
        .limit(1)
    : [];
  const themeId = storeThemeOf(operating?.profile);
  const card: SmartStoreCard = {
    cardId: randomUUID(),
    revision: 1,
    vertical: "GENERAL",
    store: { name: own[0]!.sellerName.slice(0, 120) || "بائع", kind: business ? "BUSINESS" : "INDIVIDUAL", sponsored: own.some((listing) => listing.isSponsored), verified: Boolean(business), mode: "SELL_INSIDE_JASSIM", ...(themeId ? { themeId } : {}) },
    sections,
    primaryAction: { kind: "ADD_TO_CART", label: "إضافة إلى السلة" },
    status: "READY",
  };
  card.quote = computeQuote(card);
  const composed = composeCard(card, { listings: own, subject });
  return own.length === 1 && own[0]!.options ? withOptionsQuote(composed, own[0]!, market).card : composed;
}

// ─── 1B: real product options (offers.data.options) ────────────────────────────────────────────

/**
 * The card sections for a listing's stored options: a single choice is a picker (swatches for a
 * colour, sizes for a size), several choices are a customizer. A food item's single choices (the
 * patty, the bread) are customizers too, so the burger stage can draw them as layers. Only groups
 * with something to choose are shown; out-of-stock values are shown as unavailable. Nothing is
 * pre-selected: the buyer chooses, and the quote says what is still missing.
 */
export function optionSectionsFor(options: ListingOptions | undefined, currency: string, market: { currencyCode: string; minorUnitScale: number }, food = false): SmartSection[] {
  return offeredGroups(options).map((group): SmartSection => {
    const delta = (minor: number) => (minor > 0 ? { delta: money(minor, currency, market) } : {});
    if (group.selection === "MULTI" || group.kind === "ADDON" || (food && group.kind === "VARIANT"))
      return {
        kind: "CUSTOMIZER",
        groupId: group.id,
        label: group.label,
        multi: group.selection === "MULTI",
        required: group.required,
        max: group.max,
        options: group.values.map((value) => ({ id: value.id, label: value.label, ...delta(value.deltaMinor), available: value.available, selected: false })),
      };
    return {
      kind: "VARIANT_PICKER",
      groupId: group.id,
      label: group.label,
      style: group.kind === "COLOR" ? "SWATCH" : group.kind === "SIZE" ? "SIZE" : "CHIP",
      options: group.values.map((value) => ({ id: value.id, label: value.label, ...(value.colorHex ? { color: value.colorHex } : {}), ...delta(value.deltaMinor), available: value.available, selected: false })),
    };
  });
}

/** The value ids the card currently has selected (options sections only, never the quantity). */
export function cardSelection(card: SmartStoreCard): string[] {
  return card.sections.flatMap((section) =>
    section.kind === "CUSTOMIZER" || (section.kind === "VARIANT_PICKER" && section.style !== "STEPPER") ? section.options.filter((option) => option.selected).map((option) => option.id) : [],
  );
}
const cardQuantity = (card: SmartStoreCard) =>
  Number((card.sections.find((section) => section.kind === "VARIANT_PICKER" && section.style === "STEPPER") as Extract<SmartSection, { kind: "VARIANT_PICKER" }> | undefined)?.options.find((option) => option.selected)?.label ?? 1) || 1;

/**
 * The quote of a product card with options, from the ONE pricing function on the listing's current
 * stored options and price (the card's own copy is never the authority). Incomplete or unavailable
 * choices give a non-final quote and say what is missing.
 */
export function withOptionsQuote(card: SmartStoreCard, listing: ListingRecord, market: { currencyCode: string; minorUnitScale: number }, now = new Date()): { card: SmartStoreCard; priced: PricedSelection } {
  const base = priceMinor(listing, market) ?? 0;
  const priced = priceSelection(listing.options, base, cardSelection(card));
  const quantity = cardQuantity(card);
  const amount = (minor: number) => money(minor, listing.currency, market);
  // An incomplete choice shows the listing's own price (not final) until the buyer completes it.
  const unit = priced.ok ? priced.unitMinor : base;
  const chosen = priced.ok ? priced.options : [];
  const lines = [{ label: listing.title.slice(0, 80), amount: amount(base) }, ...chosen.filter((option) => option.deltaMinor > 0).map((option) => ({ label: `${option.groupLabel}: ${option.valueLabel}`.slice(0, 80), amount: amount(option.deltaMinor) }))];
  if (quantity > 1) lines.push({ label: `× ${quantity}`, amount: { ...amount(0), label: `× ${quantity}` } });
  const next: SmartStoreCard = {
    ...card,
    quote: { total: amount(unit * quantity), lines: lines.slice(0, 24), final: priced.ok && card.store.mode === "SELL_INSIDE_JASSIM", expiresAt: new Date(now.getTime() + QUOTE_TTL_MS).toISOString() },
  };
  if (!priced.ok) next.notice = priced.message.slice(0, 300);
  else if (card.notice && /^(?:اختر|يمكن اختيار|الخيار المختار|أحد الخيارات)/.test(card.notice)) delete next.notice;
  return { card: SmartStoreCard.parse(next), priced };
}

async function listingForCard(market: Market, card: SmartStoreCard): Promise<ListingRecord | undefined> {
  const detail = card.sections.find((section) => section.kind === "PRODUCT_DETAIL") as Extract<SmartSection, { kind: "PRODUCT_DETAIL" }> | undefined;
  if (!detail) return undefined;
  const [listing] = (await searchMarketplaceListings(market, { search: "", allowedIds: [detail.productId], limit: 1 })) as ListingRecord[];
  return listing;
}

// ─── Persistence ────────────────────────────────────────────────────────────────────────────────

/** On by default outside production; production needs DINAR_SMART_STORE_CARDS=true (owner decision). */
export function smartStoreCardsEnabled(env: NodeJS.ProcessEnv = process.env) {
  if (env.DINAR_SMART_STORE_CARDS === "true") return true;
  if (env.DINAR_SMART_STORE_CARDS === "false") return false;
  return env.NODE_ENV !== "production";
}

/**
 * After a search reply: one card for the first store among the organic results (paid results never
 * pick the store). Failure never affects the reply; the ordinary results stay the source of truth.
 */
export async function issueCardForSearchReply(input: { actorId: string; market: Market; conversationId: string; messageId: string; listings: readonly ListingRecord[]; search?: string }) {
  if (!smartStoreCardsEnabled()) return undefined;
  const source = cardSourceForResults(input.listings, input.search);
  if (!source) return undefined;
  return issueSmartStoreCard({ actorId: input.actorId, market: input.market, listingIds: source.listingIds, conversationId: input.conversationId, messageId: input.messageId, understood: source.understood });
}

/** The store a search reply's card shows: the first organic seller's listings (paid results never pick it). */
export function cardSourceForResults(listings: readonly ListingRecord[], search?: string): { listingIds: string[]; understood: string[] } | undefined {
  const organic = listings.filter((listing) => !listing.isSponsored);
  const seller = organic[0]?.sellerId;
  if (!seller) return undefined;
  return {
    listingIds: organic.filter((listing) => listing.sellerId === seller).slice(0, 8).map((listing) => listing.id),
    understood: search?.trim() ? [search.trim().slice(0, 60)] : [],
  };
}

/**
 * Guest-first (G3): a guest explores a smart store with nothing stored and nothing written. Each
 * call rebuilds the card from the listings' live records and replays the guest's taps on it, so
 * prices, availability and the estimated total are the server's own every time. The primary action
 * (adding to a cart) is never applied here: it belongs to an account.
 */
export async function guestSmartStoreCard(input: { market: Market; cardId: string; listingIds: readonly string[]; understood?: readonly string[]; events?: readonly unknown[] }) {
  let card = SmartStoreCard.parse({ ...(await buildCardFromListings(input.market, input.listingIds, input.understood ?? [])), cardId: input.cardId });
  for (const raw of input.events ?? []) {
    const event = CardEvent.safeParse({ ...(raw as object), cardId: input.cardId, revision: card.revision });
    if (!event.success || event.data.type === "PRIMARY_ACTION" || event.data.type === "FAVORITE" || event.data.type === "SHARE") continue;
    card = applyCardEvent(card, event.data).card;
  }
  const listing = await listingForCard(input.market, card);
  return listing?.options ? withOptionsQuote(card, listing, input.market).card : card;
}

export async function issueSmartStoreCard(input: { actorId: string; market: Market; listingIds: readonly string[]; conversationId?: string; messageId?: string; understood?: readonly string[] }) {
  if (input.conversationId) {
    const [owned] = await db.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.id, input.conversationId), eq(conversations.ownerUserId, input.actorId), eq(conversations.marketId, input.market.id)));
    if (!owned) throw fail(404, "المحادثة غير موجودة", "CONVERSATION_NOT_FOUND");
  }
  const card = await buildCardFromListings(input.market, input.listingIds, input.understood);
  await db.insert(smartStoreCards).values({ id: card.cardId, ownerUserId: input.actorId, marketId: input.market.id, conversationId: input.conversationId ?? null, messageId: input.messageId ?? null, revision: card.revision, card });
  return card;
}

/** The card attached to one of the actor's assistant replies, or null. */
export async function smartStoreCardForMessage(actorId: string, messageId: string) {
  const [row] = await db.select().from(smartStoreCards).where(and(eq(smartStoreCards.messageId, messageId), eq(smartStoreCards.ownerUserId, actorId)));
  return row ? SmartStoreCard.parse(row.card) : null;
}

export async function readSmartStoreCard(actorId: string, cardId: string) {
  const [row] = await db.select().from(smartStoreCards).where(and(eq(smartStoreCards.id, cardId), eq(smartStoreCards.ownerUserId, actorId)));
  if (!row) throw fail(404, "البطاقة غير موجودة", "CARD_NOT_FOUND");
  return SmartStoreCard.parse(row.card);
}

/**
 * One browser event. The server's copy changes only at the expected revision; the primary action
 * adds Jassim listings to the actor's cart at server prices (nothing is paid or ordered here).
 */
export async function handleSmartStoreEvent(input: { actorId: string; market: Market; event: unknown }) {
  const event = CardEvent.parse(input.event);
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(smartStoreCards).where(and(eq(smartStoreCards.id, event.cardId), eq(smartStoreCards.ownerUserId, input.actorId))).for("update");
    if (!row) throw fail(404, "البطاقة غير موجودة", "CARD_NOT_FOUND");
    const card = SmartStoreCard.parse(row.card);
    if (event.type === "FAVORITE" || event.type === "SHARE") return { card, applied: false as const };
    if (event.revision !== card.revision) return { card, applied: false as const, stale: true as const };
    if (event.type === "PRIMARY_ACTION") {
      // Contact-first: the card's action is a link to the offer page; no cart write from a card
      // unless the commerce v2 cart is on.
      assertCartAvailable();
      if (card.store.mode !== "SELL_INSIDE_JASSIM" || card.primaryAction.kind !== "ADD_TO_CART") throw fail(409, "هذا الإجراء يتم عبر المتجر نفسه", "ACTION_NOT_AVAILABLE_HERE");
      const detail = card.sections.find((section) => section.kind === "PRODUCT_DETAIL") as Extract<SmartSection, { kind: "PRODUCT_DETAIL" }> | undefined;
      const grid = card.sections.find((section) => section.kind === "PRODUCT_GRID") as Extract<SmartSection, { kind: "PRODUCT_GRID" }> | undefined;
      const quantity = cardQuantity(card);
      const hasOptionSections = card.sections.some((section) => section.kind === "CUSTOMIZER" || (section.kind === "VARIANT_PICKER" && section.style !== "STEPPER"));
      // 1B: a card with options is added only when its listing has stored options (the server prices
      // them now) and the choice is complete; never at a price other than the one shown.
      let optionsPriced: PricedSelection | undefined;
      if (hasOptionSections) {
        const live = detail ? await listingForCard(input.market, card) : undefined;
        if (!live?.options) throw fail(409, "إضافة المنتج بخياراته إلى السلة غير متاحة الآن؛ تواصل مع المتجر لإتمام طلبك.", "OPTIONS_NOT_SUPPORTED_YET");
        optionsPriced = withOptionsQuote(card, live, input.market).priced;
        if (!optionsPriced.ok && (optionsPriced.code === "MISSING_REQUIRED" || optionsPriced.code === "TOO_FEW"))
          throw fail(409, optionsPriced.message, "OPTIONS_INCOMPLETE");
      }
      const chosen = detail ? [{ listingId: detail.productId, quantity, shown: detail.price }] : (grid?.products ?? []).filter((product) => product.selected && product.available).map((product) => ({ listingId: product.id, quantity: 1, shown: product.price }));
      if (!chosen.length) throw fail(409, "اختر منتجًا أولًا", "NOTHING_SELECTED");
      // The price shown must still be the listing's price now: otherwise the card is refreshed from the
      // listings and the buyer decides again (nothing is added at a price they did not see).
      const current = (await searchMarketplaceListings(input.market, { search: "", allowedIds: chosen.map((item) => item.listingId), limit: chosen.length })) as ListingRecord[];
      const changed =
        chosen.some((item) => {
          const listing = current.find((row) => row.id === item.listingId);
          return !listing || listing.currency !== item.shown.currency || priceMinor(listing, input.market) !== item.shown.minor;
        }) ||
        // The options' current price or availability differs from what the card showed.
        (optionsPriced !== undefined && (!optionsPriced.ok || card.quote?.total.minor !== optionsPriced.unitMinor * quantity || card.quote?.final !== true));
      if (changed) {
        const understood = (card.sections.find((section) => section.kind === "UNDERSTOOD_REQUEST") as Extract<SmartSection, { kind: "UNDERSTOOD_REQUEST" }> | undefined)?.chips.map((chip) => chip.label) ?? [];
        const ids = detail ? [detail.productId] : (grid?.products ?? []).map((product) => product.id);
        let fresh: SmartStoreCard;
        try {
          fresh = await buildCardFromListings(input.market, ids, understood, card.subject === "STORE" ? "STORE" : undefined);
        } catch {
          fresh = { ...card, status: "UNAVAILABLE", quote: undefined };
        }
        const next = SmartStoreCard.parse({ ...fresh, cardId: card.cardId, revision: card.revision + 1, notice: "تغيّر السعر أو التوفر منذ عرض البطاقة؛ هذه الأسعار الحالية. راجعها ثم أضف مجددًا." });
        await tx.update(smartStoreCards).set({ revision: next.revision, card: next, updatedAt: new Date() }).where(eq(smartStoreCards.id, card.cardId));
        return { card: next, applied: false as const, priceChanged: true as const };
      }
      const items = chosen.map(({ listingId, quantity: amount }) => ({ listingId, quantity: amount }));
      // Inside the card's own transaction: the cart write and the card's new revision commit
      // together, so a retry of the same revision can never add twice.
      for (const item of items)
        await addMarketplaceCartItem({ userId: input.actorId, expectedMarketId: input.market.id, listingId: item.listingId, quantity: item.quantity, ...(optionsPriced?.ok ? { selection: optionsPriced.selection } : {}) }, tx);
      const next = { ...card, revision: card.revision + 1, notice: "أُضيف إلى سلتك بأسعار المتجر الحالية؛ المراجعة والدفع من السلة." };
      await tx.update(smartStoreCards).set({ revision: next.revision, card: next, updatedAt: new Date() }).where(eq(smartStoreCards.id, card.cardId));
      return { card: SmartStoreCard.parse(next), applied: true as const, addedToCart: items.length };
    }
    let result = applyCardEvent(card, event);
    if (!result.changed) return { card, applied: false as const };
    // 1B: a product card with options is re-priced by the server's pricing function on every tap.
    const live = result.card.sections.some((section) => section.kind === "CUSTOMIZER" || (section.kind === "VARIANT_PICKER" && section.style !== "STEPPER")) ? await listingForCard(input.market, result.card) : undefined;
    if (live?.options) result = { ...result, card: withOptionsQuote(result.card, live, input.market).card };
    await tx.update(smartStoreCards).set({ revision: result.card.revision, card: result.card, updatedAt: new Date() }).where(eq(smartStoreCards.id, card.cardId));
    return { card: result.card, applied: true as const };
  });
}
