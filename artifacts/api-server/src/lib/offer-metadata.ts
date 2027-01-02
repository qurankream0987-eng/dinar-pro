/**
 * Server-side Offer Classification, Pricing Integrity & Search Indexing Authority
 * (Addendum §A2 & §A3 / G-07 Server Completion).
 *
 * Trust Rules:
 * 1. Client inputs (`attributes.referencePriceVerified`, `serverPriceHistory`, etc.) are NEVER
 *    trusted as verified reference prices. Any client-supplied `referencePriceVerified` or
 *    `serverPriceHistory` is stripped on write.
 * 2. `VERIFIED_DISCOUNT` is granted ONLY when `offers.data.serverPriceHistory` records a real,
 *    server-observed price reduction on an already-published listing (`previousUnitPriceMinor > currentUnitPriceMinor`).
 * 3. When a seller declares an `originalPrice` > `unitPrice` without server price-drop history,
 *    the offer is classified honestly as `UNVERIFIED_PROMO_PRICE` (never as a verified discount).
 * 4. `WHOLESALE_PRICE` and `BUNDLE_OFFER` require validated structured terms (`minOrderQuantity >= 2`
 *    or `wholesaleTiers`, and `bundleItems` respectively), with server-calculated minor-unit totals.
 * 5. `LOW_PRICE` requires a fixed/negotiable positive price verified against active peers or
 *    explicit peer median context when available; never fabricated.
 * 6. Expired offers (`expiresAt <= now`) are marked `expired: true` and excluded from active
 *    buyer offer discovery.
 */

import { normalizeSearch } from "../ai/search-context";

export const SERVER_OFFER_CLASSIFICATIONS = [
  "VERIFIED_DISCOUNT",
  "UNVERIFIED_PROMO_PRICE",
  "LOW_PRICE",
  "BUNDLE_OFFER",
  "WHOLESALE_PRICE",
  "NEGOTIABLE",
  "QUOTE_REQUIRED",
  "STANDARD",
] as const;

export type ServerOfferClassification = (typeof SERVER_OFFER_CLASSIFICATIONS)[number];

export type ServerOfferSearchIntent =
  | "GENUINE_DISCOUNT"
  | "CHEAP_PRICE"
  | "WHOLESALE"
  | "BUNDLE"
  | "ALL_OFFERS";

export type ServerWholesaleTier = {
  minQuantity: number;
  unitPriceMinor: number;
  unitPrice: string;
};

export type ServerPriceHistoryRecord = {
  /** Highest or immediate prior published unit price observed by the server before a reduction. */
  previousUnitPriceMinor: number;
  recordedAt: string;
};

export type ServerOfferSummary = {
  classification: ServerOfferClassification;
  isSpecialOffer: boolean;
  /**
   * True ONLY when `verifiedReferencePrice` is a server-observed price: the price history, or the
   * live unit price a running `temporaryOffer` is discounted from.
   */
  referencePriceVerified: boolean;
  verifiedReferencePrice: string | null;
  verifiedReferencePriceMinor: number | null;
  verifiedDiscountAmount: string | null;
  verifiedDiscountMinor: number | null;
  verifiedDiscountPercent: number | null;
  /** Seller-declared promotional reference price when NOT server-verified (labeled honestly, never as verified %). */
  sellerPromoReferencePrice: string | null;
  sellerPromoReferencePriceMinor: number | null;
  minOrderQuantity: number | null;
  /** Authoritative server-calculated MOQ total (`unitPriceMinor * minOrderQuantity`). */
  serverMinOrderTotal: string | null;
  serverMinOrderTotalMinor: number | null;
  wholesaleTiers: ServerWholesaleTier[];
  /** Present when the seller has quantity prices this viewer may not read (trader-prices.ts). */
  tradersOnly?: true;
  /** The seller's time-limited offer while it runs (price below the live unit price, until endsAt). */
  temporaryOffer: { price: string; priceMinor: number; endsAt: string; percent: number } | null;
  bundleItems: string[];
  offerConditions: string | null;
  startsAt: string | null;
  expiresAt: string | null;
  expired: boolean;
};

const RESERVED_CLIENT_ATTR_KEYS = new Set([
  "referencePriceVerified",
  "reference_price_verified",
  "serverPriceHistory",
  "server_price_history",
  "verifiedReferencePrice",
  "verifiedDiscountPercent",
]);

export function formatMinorAmount(minor: number, scale: number): string {
  return (minor / 10 ** scale).toFixed(scale);
}

function parsePositiveMinorFromAttr(
  raw: unknown,
  scale: number,
): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    const minor = Math.round(raw * 10 ** scale);
    return Number.isSafeInteger(minor) && minor > 0 && minor <= 2_000_000_000 ? minor : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
    const numeric = Number(trimmed);
    if (!Number.isFinite(numeric) || numeric <= 0) return null;
    const minor = Math.round(numeric * 10 ** scale);
    return Number.isSafeInteger(minor) && minor > 0 && minor <= 2_000_000_000 ? minor : null;
  }
  return null;
}

function parseMinOrderQuantity(attributes: Record<string, unknown>, data: Record<string, unknown>): number | null {
  const raw =
    data.minOrderQuantity ??
    attributes.minOrderQuantity ??
    attributes.moq ??
    attributes.min_qty ??
    attributes.minimumOrderQuantity;
  if (raw === undefined || raw === null || raw === "") return null;
  const parsed = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isInteger(parsed) || parsed < 2 || parsed > 100_000) return null;
  return parsed;
}

function parseBundleItems(attributes: Record<string, unknown>, data: Record<string, unknown>): string[] {
  const raw = data.bundleItems ?? attributes.bundleItems ?? attributes.bundle ?? attributes.includedItems;
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0 && item.length <= 120)
      .slice(0, 12);
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw
      .split(/[,،+\n]+/u)
      .map((item) => item.trim())
      .filter((item) => item.length > 0 && item.length <= 120)
      .slice(0, 12);
  }
  return [];
}

function parseWholesaleTiers(
  attributes: Record<string, unknown>,
  data: Record<string, unknown>,
  scale: number,
  baseUnitPriceMinor: number | null,
): ServerWholesaleTier[] {
  const raw = data.wholesaleTiers ?? attributes.wholesaleTiers;
  let items: unknown[] = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === "string" && raw.trim().length > 0) {
    // Supports compact seller tier format e.g. "5:95, 10:88" or JSON array string.
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) items = parsed;
      } catch {
        items = [];
      }
    } else {
      items = trimmed.split(/[,،;]+/u).map((entry) => {
        const [qtyPart, pricePart] = entry.split(/[:=-]/u).map((s) => s?.trim());
        return { minQuantity: Number(qtyPart), unitPrice: pricePart };
      });
    }
  }
  const normalized: ServerWholesaleTier[] = [];
  const seenQuantities = new Set<number>();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const minQuantity = Number(obj.minQuantity ?? obj.minQty ?? obj.quantity);
    if (!Number.isInteger(minQuantity) || minQuantity < 2 || minQuantity > 100_000 || seenQuantities.has(minQuantity)) {
      continue;
    }
    const unitPriceMinor =
      typeof obj.unitPriceMinor === "number" && Number.isSafeInteger(obj.unitPriceMinor) && obj.unitPriceMinor > 0
        ? obj.unitPriceMinor
        : parsePositiveMinorFromAttr(obj.unitPrice ?? obj.price, scale);
    if (!unitPriceMinor) continue;
    if (baseUnitPriceMinor !== null && unitPriceMinor > baseUnitPriceMinor) continue;
    seenQuantities.add(minQuantity);
    normalized.push({
      minQuantity,
      unitPriceMinor,
      unitPrice: formatMinorAmount(unitPriceMinor, scale),
    });
  }
  normalized.sort((a, b) => a.minQuantity - b.minQuantity);
  return normalized.slice(0, 6);
}

function parseIsoTimestamp(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim();
  // Accept YYYY-MM-DD (interpreted as end-of-day UTC when date-only) or full ISO timestamp.
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const parsed = new Date(`${trimmed}T23:59:59.999Z`);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/**
 * Strips any client-spoofable verification keys from `attributes` before saving a listing.
 */
export function sanitizeClientOfferAttributes<T extends Record<string, string | number> | undefined>(
  attributes: T,
): T {
  if (!attributes || typeof attributes !== "object") return attributes;
  const cleaned: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (RESERVED_CLIENT_ATTR_KEYS.has(key)) continue;
    cleaned[key] = value;
  }
  return cleaned as T;
}

/**
 * Computes the updated `serverPriceHistory` stored inside `offers.data` when a listing is created
 * or updated. Never trusts client input:
 * - On create: returns `undefined` (a brand-new listing has no verified prior published price).
 * - On update of a PUBLISHED listing:
 *   - If `nextUnitPriceMinor < currentUnitPriceMinor`: records `previousUnitPriceMinor` (keeping an
 *     existing higher verified anchor if the price was lowered multiple times, or recording the
 *     prior published price).
 *   - If `nextUnitPriceMinor >= existingAnchor` (price raised back up or above prior price): clears
 *     `serverPriceHistory` so no stale discount remains.
 */
export function nextServerPriceHistory(input: {
  previousStatus?: string;
  previousUnitPriceMinor?: number | null;
  previousData?: Record<string, unknown>;
  nextUnitPriceMinor: number | null;
  now?: Date;
}): ServerPriceHistoryRecord | null {
  const { previousStatus, previousUnitPriceMinor, previousData, nextUnitPriceMinor } = input;
  if (nextUnitPriceMinor === null || nextUnitPriceMinor <= 0) return null;

  const existingRaw = previousData?.serverPriceHistory as Partial<ServerPriceHistoryRecord> | undefined;
  const existingMinor =
    existingRaw &&
    typeof existingRaw.previousUnitPriceMinor === "number" &&
    Number.isSafeInteger(existingRaw.previousUnitPriceMinor) &&
    existingRaw.previousUnitPriceMinor > 0
      ? existingRaw.previousUnitPriceMinor
      : null;

  if (
    previousStatus === "PUBLISHED" &&
    typeof previousUnitPriceMinor === "number" &&
    Number.isSafeInteger(previousUnitPriceMinor) &&
    previousUnitPriceMinor > nextUnitPriceMinor
  ) {
    const anchorMinor = existingMinor && existingMinor > previousUnitPriceMinor ? existingMinor : previousUnitPriceMinor;
    return {
      previousUnitPriceMinor: anchorMinor,
      recordedAt: (input.now ?? new Date()).toISOString(),
    };
  }

  if (existingMinor && existingMinor > nextUnitPriceMinor) {
    return {
      previousUnitPriceMinor: existingMinor,
      recordedAt: typeof existingRaw?.recordedAt === "string" ? existingRaw.recordedAt : (input.now ?? new Date()).toISOString(),
    };
  }

  return null;
}

/**
 * Authoritative server computation of `offerSummary` from a stored `offers` row.
 */
export function computeServerOfferSummary(input: {
  unitPriceMinor: number | null;
  pricingMode: string;
  priceRepresentation?: string | null;
  data: Record<string, unknown>;
  minorUnitScale: number;
  /** Optional peer median in minor units (when >= 3 active peers exist in same market + category). */
  categoryPeerMedianMinor?: number | null;
  now?: Date;
}): ServerOfferSummary {
  const { unitPriceMinor, pricingMode, priceRepresentation, data, minorUnitScale } = input;
  const now = input.now ?? new Date();
  const attributes =
    data.attributes && typeof data.attributes === "object" && !Array.isArray(data.attributes)
      ? (data.attributes as Record<string, unknown>)
      : {};

  const startsAt = parseIsoTimestamp(data.offerStartsAt ?? attributes.offerStartsAt ?? attributes.startsAt);
  const expiresAt = parseIsoTimestamp(data.offerExpiresAt ?? attributes.offerExpiresAt ?? attributes.expiresAt ?? attributes.validUntil);
  const expired = Boolean(expiresAt && new Date(expiresAt).getTime() <= now.getTime());

  const rawConditions = data.offerConditions ?? attributes.offerConditions ?? attributes.conditions ?? attributes.terms;
  const offerConditions =
    typeof rawConditions === "string" && rawConditions.trim().length > 0
      ? rawConditions.trim().slice(0, 280)
      : null;

  const minOrderQuantity = parseMinOrderQuantity(attributes, data);
  const serverMinOrderTotalMinor =
    minOrderQuantity && unitPriceMinor !== null && unitPriceMinor > 0
      ? unitPriceMinor * minOrderQuantity
      : null;
  const serverMinOrderTotal =
    serverMinOrderTotalMinor !== null ? formatMinorAmount(serverMinOrderTotalMinor, minorUnitScale) : null;

  const wholesaleTiers = parseWholesaleTiers(attributes, data, minorUnitScale, unitPriceMinor);
  const bundleItems = parseBundleItems(attributes, data);

  // 1. Check server-controlled verified price-drop history ONLY (never client attributes).
  const historyRaw = data.serverPriceHistory as Partial<ServerPriceHistoryRecord> | undefined;
  const historyPrevMinor =
    historyRaw &&
    typeof historyRaw.previousUnitPriceMinor === "number" &&
    Number.isSafeInteger(historyRaw.previousUnitPriceMinor) &&
    unitPriceMinor !== null &&
    unitPriceMinor > 0 &&
    historyRaw.previousUnitPriceMinor > unitPriceMinor
      ? historyRaw.previousUnitPriceMinor
      : null;

  const verifiedDiscountMinor =
    historyPrevMinor !== null && unitPriceMinor !== null ? historyPrevMinor - unitPriceMinor : null;
  const verifiedDiscountPercent =
    historyPrevMinor !== null && verifiedDiscountMinor !== null
      ? Math.round((verifiedDiscountMinor / historyPrevMinor) * 100)
      : null;
  const historyDiscount =
    historyPrevMinor !== null &&
    verifiedDiscountMinor !== null &&
    verifiedDiscountMinor > 0 &&
    verifiedDiscountPercent !== null &&
    verifiedDiscountPercent >= 1 &&
    verifiedDiscountPercent <= 95;
  // A seller's time-limited offer (data.temporaryOffer, server-checked on write) is a discount from
  // the live unit price while it runs; it lapses on its own at endsAt (nothing is reverted).
  const temporary = historyDiscount ? null : activeTemporaryOffer(data, unitPriceMinor, pricingMode, now);
  const hasVerifiedDiscount = historyDiscount || temporary !== null;

  // 2. Check seller-declared promotional original price (unverified if no server price history).
  const declaredOriginalMinor = parsePositiveMinorFromAttr(
    attributes.originalPrice ?? attributes.referencePrice ?? attributes.oldPrice ?? attributes.beforePrice,
    minorUnitScale,
  );
  const hasUnverifiedPromo =
    !hasVerifiedDiscount &&
    declaredOriginalMinor !== null &&
    unitPriceMinor !== null &&
    unitPriceMinor > 0 &&
    declaredOriginalMinor > unitPriceMinor;

  // 3. Determine authoritative classification in strict priority order.
  let classification: ServerOfferClassification = "STANDARD";
  const effectiveRepresentation = priceRepresentation ?? pricingMode;
  if (effectiveRepresentation === "QUOTE_REQUIRED" || unitPriceMinor === null) {
    classification = "QUOTE_REQUIRED";
  } else if (bundleItems.length >= 2 || (bundleItems.length === 1 && String(attributes.offerType ?? "").toUpperCase() === "BUNDLE")) {
    classification = "BUNDLE_OFFER";
  } else if ((minOrderQuantity !== null && minOrderQuantity >= 2) || wholesaleTiers.length > 0) {
    classification = "WHOLESALE_PRICE";
  } else if (hasVerifiedDiscount) {
    classification = "VERIFIED_DISCOUNT";
  } else if (hasUnverifiedPromo) {
    classification = "UNVERIFIED_PROMO_PRICE";
  } else if (
    typeof input.categoryPeerMedianMinor === "number" &&
    input.categoryPeerMedianMinor > 0 &&
    unitPriceMinor <= Math.floor(input.categoryPeerMedianMinor * 0.85)
  ) {
    classification = "LOW_PRICE";
  } else if (effectiveRepresentation === "NEGOTIABLE" || pricingMode === "NEGOTIABLE" || pricingMode === "OPEN_TO_OFFERS") {
    classification = "NEGOTIABLE";
  }

  const isSpecialOffer =
    !expired &&
    (classification === "VERIFIED_DISCOUNT" ||
      classification === "UNVERIFIED_PROMO_PRICE" ||
      classification === "BUNDLE_OFFER" ||
      classification === "WHOLESALE_PRICE" ||
      classification === "LOW_PRICE");

  return {
    classification,
    isSpecialOffer,
    referencePriceVerified: hasVerifiedDiscount,
    verifiedReferencePrice: temporary
      ? formatMinorAmount(unitPriceMinor!, minorUnitScale)
      : hasVerifiedDiscount && historyPrevMinor !== null ? formatMinorAmount(historyPrevMinor, minorUnitScale) : null,
    verifiedReferencePriceMinor: temporary ? unitPriceMinor : hasVerifiedDiscount ? historyPrevMinor : null,
    verifiedDiscountAmount: temporary
      ? formatMinorAmount(unitPriceMinor! - temporary.priceMinor, minorUnitScale)
      : hasVerifiedDiscount && verifiedDiscountMinor !== null ? formatMinorAmount(verifiedDiscountMinor, minorUnitScale) : null,
    verifiedDiscountMinor: temporary ? unitPriceMinor! - temporary.priceMinor : hasVerifiedDiscount ? verifiedDiscountMinor : null,
    verifiedDiscountPercent: temporary ? temporary.percent : hasVerifiedDiscount ? verifiedDiscountPercent : null,
    temporaryOffer: temporary
      ? { price: formatMinorAmount(temporary.priceMinor, minorUnitScale), priceMinor: temporary.priceMinor, endsAt: temporary.endsAt, percent: temporary.percent }
      : null,
    sellerPromoReferencePrice:
      hasUnverifiedPromo && declaredOriginalMinor !== null
        ? formatMinorAmount(declaredOriginalMinor, minorUnitScale)
        : null,
    sellerPromoReferencePriceMinor: hasUnverifiedPromo ? declaredOriginalMinor : null,
    minOrderQuantity,
    serverMinOrderTotal,
    serverMinOrderTotalMinor,
    wholesaleTiers,
    bundleItems,
    offerConditions,
    startsAt,
    expiresAt,
    expired,
  };
}

/**
 * Canonical searchable tokens emitted into `offer_search_documents` (`SEARCH_TEXT_VERSION = 3`)
 * ONLY when a listing actually carries the corresponding server-validated offer structure.
 */
export function offerSearchIndexTokens(offer: {
  unitPriceMinor: number | null;
  pricingMode: string;
  data: Record<string, unknown>;
}): string[] {
  const summary = computeServerOfferSummary({
    unitPriceMinor: offer.unitPriceMinor,
    pricingMode: offer.pricingMode,
    priceRepresentation: typeof offer.data.priceRepresentation === "string" ? offer.data.priceRepresentation : null,
    data: offer.data,
    minorUnitScale: 3,
  });
  const tokens: string[] = [];
  if (summary.bundleItems.length > 0) {
    tokens.push(...summary.bundleItems);
  }
  if (summary.offerConditions) {
    tokens.push(summary.offerConditions);
  }
  if (summary.expired) return tokens;

  switch (summary.classification) {
    case "VERIFIED_DISCOUNT":
      tokens.push("عرض", "عروض", "خصم", "خصومات", "تخفيض", "تخفيضات", "تنزيلات", "offer", "offers", "discount", "sale", "deal");
      break;
    case "UNVERIFIED_PROMO_PRICE":
      tokens.push("عرض", "عروض", "ترويجي", "تخفيض", "offer", "offers", "promo", "deal");
      break;
    case "BUNDLE_OFFER":
      tokens.push("عرض", "عروض", "باقة", "باقات", "حزمة", "بكج", "باندل", "bundle", "package", "offer", "offers");
      break;
    case "WHOLESALE_PRICE":
      tokens.push("عرض", "عروض", "جملة", "بالجملة", "كميات", "تجاري", "wholesale", "bulk", "moq", "offer", "offers");
      break;
    default:
      break;
  }
  return tokens;
}

const OFFER_QUERY_META_WORDS = new Set([
  "عرض",
  "عروض",
  "العروض",
  "خصم",
  "خصومات",
  "الخصومات",
  "تخفيض",
  "تخفيضات",
  "التخفيضات",
  "تنزيلات",
  "ترويجي",
  "ترويجيه",
  "ترويجية",
  "باقه",
  "باقة",
  "باقات",
  "الباقات",
  "حزمه",
  "حزمة",
  "بكج",
  "جمله",
  "جملة",
  "بالجمله",
  "بالجملة",
  "لقطه",
  "لقطة",
  "صفقه",
  "صفقة",
  "صفقات",
  "offer",
  "offers",
  "discount",
  "discounts",
  "deal",
  "deals",
  "sale",
  "bundle",
  "bundles",
  "wholesale",
  "promo",
]);

/**
 * Detects whether a search query asks for special offers/discounts/wholesale/bundles,
 * and returns both the structured `intent` and the remaining subject tokens so a query like
 * «عروض هواتف» or «خصومات لابتوب» matches phone/laptop offers without requiring the literal
 * word «عروض» in the seller's product title.
 */
export function parseServerOfferSearchQuery(rawSearch: string): {
  intent: ServerOfferSearchIntent | null;
  cleanedTokens: string[];
  hadOfferMetaWord: boolean;
} {
  const normalized = normalizeSearch(rawSearch.replace(/[؟?!،,؛;.()«»"']+/gu, " "));
  const words = normalized.split(/\s+/u).filter(Boolean);
  if (!words.length) return { intent: null, cleanedTokens: [], hadOfferMetaWord: false };

  let intent: ServerOfferSearchIntent | null = null;
  if (/(?:^|\s)(?:جمله|جملة|بالجمله|بالجملة|كميات|wholesale|bulk)(?:\s|$)/iu.test(normalized)) {
    intent = "WHOLESALE";
  } else if (/(?:^|\s)(?:باقه|باقة|باقات|حزمه|حزمة|بكج|باندل|bundle|bundles|package)(?:\s|$)/iu.test(normalized)) {
    intent = "BUNDLE";
  } else if (/(?:^|\s)(?:خصم|خصومات|تخفيض|تخفيضات|تنزيلات|discount|discounts|sale)(?:\s|$)/iu.test(normalized)) {
    intent = "GENUINE_DISCOUNT";
  } else if (/(?:^|\s)(?:الارخص|ارخص|رخيص|رخيصه|سعر منخفض|اقل سعر|لقطه|لقطة|cheapest|cheap|low price)(?:\s|$)/iu.test(normalized)) {
    intent = "CHEAP_PRICE";
  } else if (/(?:^|\s)(?:عرض|عروض|العروض|صفقه|صفقة|صفقات|ترويجي|offers|deals|promo)(?:\s|$)/iu.test(normalized)) {
    intent = "ALL_OFFERS";
  }

  const cleanedTokens = words.filter((word) => !OFFER_QUERY_META_WORDS.has(word));
  const hadOfferMetaWord = cleanedTokens.length < words.length;
  return { intent, cleanedTokens, hadOfferMetaWord };
}

export function matchesServerOfferIntent(
  summary: ServerOfferSummary,
  intent: ServerOfferSearchIntent,
): boolean {
  if (summary.expired) return false;
  switch (intent) {
    case "GENUINE_DISCOUNT":
      return summary.classification === "VERIFIED_DISCOUNT" || summary.classification === "UNVERIFIED_PROMO_PRICE";
    case "WHOLESALE":
      return summary.classification === "WHOLESALE_PRICE";
    case "BUNDLE":
      return summary.classification === "BUNDLE_OFFER";
    case "ALL_OFFERS":
      return summary.isSpecialOffer;
    case "CHEAP_PRICE":
      return summary.classification !== "QUOTE_REQUIRED";
  }
}

/**
 * Seller-entered quantity tiers and minimum order (listing create/update and the conversation
 * draft). A tier needs a fixed unit price to discount from, each tier is cheaper than that price,
 * and the price falls as the quantity rises. Returns why the terms are refused, or null.
 *
 * The listing's unit price is unchanged. Tiers are shown to buyers; a direct order is priced by them
 * only with DINAR_WHOLESALE_ORDERS (lib/wholesale-orders).
 */
export function wholesaleTermsProblem(input: {
  tiers?: ReadonlyArray<{ minQuantity: number; unitPrice: string }> | null;
  minOrderQuantity?: number | null;
  pricingMode: string;
  unitPriceMinor: number | null;
  scale: number;
}): string | null {
  const tiers = input.tiers ?? [];
  if (input.minOrderQuantity != null && (!Number.isInteger(input.minOrderQuantity) || input.minOrderQuantity < 2 || input.minOrderQuantity > 100_000))
    return "الحد الأدنى للطلب يجب أن يكون عددًا بين 2 و100000.";
  if (!tiers.length) return null;
  if (tiers.length > 6) return "يمكن تحديد 6 شرائح جملة على الأكثر.";
  if (input.pricingMode !== "FIXED" || input.unitPriceMinor === null)
    return "أسعار الجملة تحتاج سعرًا ثابتًا للقطعة تُخصم منه.";
  const priced = tiers.map((tier) => {
    const decimals = tier.unitPrice.split(".")[1]?.length ?? 0;
    return { minQuantity: tier.minQuantity, minor: decimals > input.scale ? null : parsePositiveMinorFromAttr(tier.unitPrice, input.scale) };
  });
  if (priced.some((tier) => tier.minor === null || !Number.isInteger(tier.minQuantity) || tier.minQuantity < 2 || tier.minQuantity > 100_000))
    return "شريحة جملة غير صالحة: اكتب الكمية (2 أو أكثر) وسعر القطعة.";
  priced.sort((a, b) => a.minQuantity - b.minQuantity);
  for (const [index, tier] of priced.entries()) {
    if (tier.minor! >= input.unitPriceMinor) return `سعر الجملة لـ ${tier.minQuantity} قطعة يجب أن يكون أقل من سعر القطعة.`;
    const previous = priced[index - 1];
    if (previous && previous.minQuantity === tier.minQuantity) return `الكمية ${tier.minQuantity} مكررة في شرائح الجملة.`;
    if (previous && tier.minor! >= previous.minor!) return `سعر ${tier.minQuantity} قطعة يجب أن يكون أقل من سعر ${previous.minQuantity} قطعة.`;
  }
  if (input.minOrderQuantity != null && priced[0]!.minQuantity < input.minOrderQuantity)
    return "أصغر شريحة جملة أقل من الحد الأدنى للطلب.";
  return null;
}

/**
 * The running time-limited price exactly as the listing shows it, or null: an order placed while the
 * card says «عرض مؤقت» is charged that price, and the listed price again once it ends.
 */
export function shownTemporaryPrice(listing: { unitPriceMinor: number | null; pricingMode?: string; data?: unknown }, now = new Date()): number | null {
  if (!listing.data || listing.pricingMode === undefined) return null;
  const summary = computeServerOfferSummary({ unitPriceMinor: listing.unitPriceMinor, pricingMode: listing.pricingMode, data: listing.data as Record<string, unknown>, minorUnitScale: 0, now });
  return summary.expired ? null : (summary.temporaryOffer?.priceMinor ?? null);
}

/** A seller's time-limited offer as stored in listing data (written only by the listing update). */
export type StoredTemporaryOffer = { priceMinor: number; endsAt: string; startedAt: string };

export const TEMPORARY_OFFER_LIMITS = { minDurationMs: 60 * 60 * 1000, maxDurationMs: 30 * 24 * 60 * 60 * 1000, minPercent: 1, maxPercent: 95 };

const discountPercent = (baseMinor: number, offerMinor: number) => Math.round(((baseMinor - offerMinor) / baseMinor) * 100);

/**
 * Why a time-limited offer is refused, or null: it needs a fixed unit price, is 1–95% below it,
 * and runs between one hour and 30 days from now.
 */
export function temporaryOfferProblem(input: { priceMinor: number | null; endsAt: Date; now: Date; pricingMode: string; unitPriceMinor: number | null }): string | null {
  if (input.pricingMode !== "FIXED" || input.unitPriceMinor === null || input.unitPriceMinor <= 0)
    return "العرض المؤقت يحتاج سعرًا ثابتًا للإعلان يُخصم منه.";
  if (input.priceMinor === null || !Number.isSafeInteger(input.priceMinor) || input.priceMinor <= 0) return "سعر العرض غير صالح.";
  if (input.priceMinor >= input.unitPriceMinor) return "سعر العرض يجب أن يكون أقل من سعر الإعلان الحالي.";
  const percent = discountPercent(input.unitPriceMinor, input.priceMinor);
  if (percent < TEMPORARY_OFFER_LIMITS.minPercent || percent > TEMPORARY_OFFER_LIMITS.maxPercent)
    return "الخصم يجب أن يكون بين 1% و95% من سعر الإعلان.";
  const duration = input.endsAt.getTime() - input.now.getTime();
  if (!Number.isFinite(duration) || duration < TEMPORARY_OFFER_LIMITS.minDurationMs || duration > TEMPORARY_OFFER_LIMITS.maxDurationMs)
    return "مدة العرض يجب أن تكون بين ساعة و30 يومًا.";
  return null;
}

/** The stored offer while it runs and is still below the live price (a later price cut can end it). */
export function activeTemporaryOffer(
  data: Record<string, unknown>,
  unitPriceMinor: number | null,
  pricingMode: string,
  now: Date,
): { priceMinor: number; endsAt: string; percent: number } | null {
  const raw = data.temporaryOffer as Partial<StoredTemporaryOffer> | null | undefined;
  if (!raw || typeof raw !== "object" || typeof raw.priceMinor !== "number" || typeof raw.endsAt !== "string") return null;
  if (pricingMode !== "FIXED" || unitPriceMinor === null || !Number.isSafeInteger(raw.priceMinor) || raw.priceMinor <= 0 || raw.priceMinor >= unitPriceMinor) return null;
  const ends = Date.parse(raw.endsAt);
  if (!Number.isFinite(ends) || ends <= now.getTime()) return null;
  const percent = discountPercent(unitPriceMinor, raw.priceMinor);
  if (percent < TEMPORARY_OFFER_LIMITS.minPercent || percent > TEMPORARY_OFFER_LIMITS.maxPercent) return null;
  return { priceMinor: raw.priceMinor, endsAt: new Date(ends).toISOString(), percent };
}
