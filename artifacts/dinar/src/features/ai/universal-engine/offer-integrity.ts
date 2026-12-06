import type { PricingClassification, UniversalCardSpec, UniversalPricing } from "./universal-card-schema";

/**
 * Intelligent Offer Pricing Integrity & Comparison Engine (Sections 5 & 6).
 *
 * Non-negotiable pricing integrity rules:
 * 1. Never invent an original/reference price.
 * 2. Never calculate or display a verified discount unless `referencePriceVerified === true`
 *    and `policyAllowsDiscount !== false` and `currentPriceMinor < originalPriceMinor`.
 * 3. A current low price without a verified reference price is `LOW_PRICE`, never a discount.
 * 4. Wholesale pricing (`minOrderQuantity > 1` or `isWholesale`) is `WHOLESALE_PRICE`,
 *    not an ordinary retail discount unless verified evidence exists.
 * 5. Never invent stock, shipping fees, savings, or unsupported countdown timers.
 */

export interface OfferPricingInput {
  currentPriceMinor?: number | null;
  originalPriceMinor?: number | null;
  currency?: string;
  minorUnitScale?: number;
  /** True ONLY when backed by reliable historical/server price evidence. */
  referencePriceVerified?: boolean;
  /** Policy switch allowing discount display for this market/category. */
  policyAllowsDiscount?: boolean;
  minOrderQuantity?: number | null;
  quantityLimit?: number | null;
  isWholesale?: boolean;
  bundleExtras?: readonly string[];
  pricingModel?: "FIXED" | "NEGOTIABLE" | "QUOTE_REQUIRED" | "PROJECT_BASED" | "HOURLY";
  unitLabel?: string;
  expiresAt?: string | null;
  nowMs?: number;
}

export interface OfferIntegrityResult {
  valid: boolean;
  errors: string[];
  expired: boolean;
  pricing: UniversalPricing;
}

export function formatMinorPrice(minor: number, scale: number, currency?: string): string {
  const factor = 10 ** scale;
  const major = minor / factor;
  const formatted =
    scale === 0
      ? String(Math.round(major))
      : major.toFixed(scale).replace(/\.?0+$/, (match) => (match.startsWith(".") ? "" : match));
  return currency ? `${formatted} ${currency}` : formatted;
}

export function isOfferExpired(expiresAt?: string | null, nowMs = Date.now()): boolean {
  if (!expiresAt) return false;
  const parsed = Date.parse(expiresAt);
  if (Number.isNaN(parsed)) return false;
  return parsed <= nowMs;
}

export function classifyOfferPricing(input: OfferPricingInput): OfferIntegrityResult {
  const errors: string[] = [];
  const scale = input.minorUnitScale ?? 2;
  const currency = input.currency;
  const expired = isOfferExpired(input.expiresAt, input.nowMs);

  if (input.currentPriceMinor !== undefined && input.currentPriceMinor !== null && input.currentPriceMinor <= 0) {
    errors.push("السعر الحالي يجب أن يكون أكبر من صفر.");
  }
  if (input.originalPriceMinor !== undefined && input.originalPriceMinor !== null && input.originalPriceMinor <= 0) {
    errors.push("السعر المرجعي يجب أن يكون أكبر من صفر.");
  }
  if (input.minOrderQuantity !== undefined && input.minOrderQuantity !== null && input.minOrderQuantity < 1) {
    errors.push("الحد الأدنى للكمية غير صالح.");
  }
  if (input.quantityLimit !== undefined && input.quantityLimit !== null && input.quantityLimit < 1) {
    errors.push("حد الكمية للعرض يجب أن يكون 1 على الأقل.");
  }
  if (expired) {
    errors.push("انتهت صلاحية هذا العرض.");
  }

  const hasCurrent = typeof input.currentPriceMinor === "number" && input.currentPriceMinor > 0;
  const hasOriginal = typeof input.originalPriceMinor === "number" && input.originalPriceMinor > 0;
  const hasBundle = Boolean(input.bundleExtras && input.bundleExtras.length > 0);
  const isWholesale = Boolean(input.isWholesale || (input.minOrderQuantity && input.minOrderQuantity > 1));

  if (hasCurrent && hasOriginal && input.currentPriceMinor! >= input.originalPriceMinor!) {
    errors.push("سعر العرض يجب أن يكون أقل من السعر المرجعي ليُعد تخفيضًا.");
  }

  if (!hasCurrent) {
    const fallbackModel: PricingClassification = input.pricingModel ?? "QUOTE_REQUIRED";
    const displayLabel =
      fallbackModel === "PROJECT_BASED"
        ? "تسعير حسب المشروع"
        : fallbackModel === "HOURLY"
          ? "تسعير بالساعة"
          : fallbackModel === "NEGOTIABLE"
            ? "قابل للتفاوض"
            : "حسب الاتفاق";
    return {
      valid: errors.length === 0,
      errors,
      expired,
      pricing: {
        classification: fallbackModel,
        displayLabel,
        referencePriceVerified: false,
      },
    };
  }

  const currentLabel = formatMinorPrice(input.currentPriceMinor!, scale, currency);
  const originalLabel = hasOriginal ? formatMinorPrice(input.originalPriceMinor!, scale, currency) : undefined;

  let classification: PricingClassification = input.pricingModel ?? "FIXED";
  let verifiedDiscountPercent: number | undefined;
  let note: string | undefined;

  if (isWholesale) {
    classification = "WHOLESALE_PRICE";
    note = input.minOrderQuantity
      ? `سعر جملة — الحد الأدنى ${input.minOrderQuantity} وحدة`
      : "تسعير جملة";
  } else if (hasOriginal && input.currentPriceMinor! < input.originalPriceMinor!) {
    const canVerifyDiscount = Boolean(input.referencePriceVerified) && input.policyAllowsDiscount !== false;
    if (canVerifyDiscount) {
      const pct = Math.round(((input.originalPriceMinor! - input.currentPriceMinor!) / input.originalPriceMinor!) * 100);
      if (pct >= 1 && pct <= 99) {
        classification = "VERIFIED_DISCOUNT";
        verifiedDiscountPercent = pct;
        note = `خصم موثق ${pct}% عن السعر المرجعي`;
      } else {
        classification = "UNVERIFIED_PROMO_PRICE";
      }
    } else {
      classification = "UNVERIFIED_PROMO_PRICE";
      note = "سعر ترويجي — السعر المرجعي مصرح به من البائع ولم يُتحقق منه بعد";
    }
  } else if (hasBundle) {
    classification = "BUNDLE_OFFER";
    note = "عرض حزمة مع إضافات مذكورة من البائع";
  } else if (input.pricingModel === undefined) {
    classification = "LOW_PRICE";
  }

  return {
    valid: errors.length === 0,
    errors,
    expired,
    pricing: {
      classification,
      displayLabel: input.unitLabel ? `${currentLabel} / ${input.unitLabel}` : currentLabel,
      currentPriceMinor: input.currentPriceMinor!,
      ...(hasOriginal ? { originalPriceMinor: input.originalPriceMinor!, originalPriceLabel: originalLabel } : {}),
      ...(currency ? { currency, minorUnitScale: scale } : {}),
      referencePriceVerified: Boolean(input.referencePriceVerified && classification === "VERIFIED_DISCOUNT"),
      ...(verifiedDiscountPercent !== undefined ? { verifiedDiscountPercent } : {}),
      ...(input.unitLabel ? { unitLabel: input.unitLabel } : {}),
      ...(input.minOrderQuantity && input.minOrderQuantity > 0 ? { minOrderQuantity: input.minOrderQuantity } : {}),
      ...(input.quantityLimit && input.quantityLimit > 0 ? { quantityLimit: input.quantityLimit } : {}),
      ...(note ? { note } : {}),
    },
  };
}

export type OfferSearchIntent =
  | "GENUINE_DISCOUNT"
  | "WHOLESALE"
  | "CHEAP_PRICE"
  | "ALL_OFFERS"
  | "GENERAL";

/**
 * Classifies a buyer's search intent for offers/discounts/wholesale without confusing
 * ordinary cheap searches with genuine discounts.
 */
export function classifyOfferSearchIntent(query: string): OfferSearchIntent {
  const q = query.trim().toLowerCase();
  if (/(?:جمله|جملة|بالجمله|بالجملة|مورد|توريد|wholesale|bulk|supplier)/iu.test(q)) {
    return "WHOLESALE";
  }
  if (/(?:خصم|خصومات|تخفيض|تخفيضات|discount|sale|off\b)/iu.test(q)) {
    return "GENUINE_DISCOUNT";
  }
  if (/(?:عروض|عرض\s+|offers?|deals?|bundle)/iu.test(q)) {
    return "ALL_OFFERS";
  }
  if (/(?:رخيص|ارخص|أرخص|cheap|cheapest|budget)/iu.test(q)) {
    return "CHEAP_PRICE";
  }
  return "GENERAL";
}

/**
 * Filters & ranks real eligible cards for buyer offer discovery:
 * - Never includes expired or unpublished/rejected cards.
 * - Never labels a plain low-priced item as a genuine discount.
 */
export function selectEligibleOfferCards(
  cards: readonly UniversalCardSpec[],
  query: string,
  nowMs = Date.now(),
): { intent: OfferSearchIntent; cards: UniversalCardSpec[] } {
  const intent = classifyOfferSearchIntent(query);
  const eligible = cards.filter((card) => {
    if (card.publicationStatus !== "PUBLISHED") return false;
    if (card.offerMeta?.expired || isOfferExpired(card.offerMeta?.expiresAt, nowMs)) return false;
    return true;
  });

  const byPriceAsc = (a: UniversalCardSpec, b: UniversalCardSpec) => {
    const pa = a.pricing?.currentPriceMinor ?? Number.MAX_SAFE_INTEGER;
    const pb = b.pricing?.currentPriceMinor ?? Number.MAX_SAFE_INTEGER;
    return pa - pb;
  };

  switch (intent) {
    case "WHOLESALE":
      return {
        intent,
        cards: eligible
          .filter((c) => c.entityType === "WHOLESALE_OFFER" || c.pricing?.classification === "WHOLESALE_PRICE")
          .sort(byPriceAsc),
      };
    case "GENUINE_DISCOUNT":
      return {
        intent,
        cards: eligible
          .filter((c) => c.pricing?.classification === "VERIFIED_DISCOUNT")
          .sort((a, b) => (b.pricing?.verifiedDiscountPercent ?? 0) - (a.pricing?.verifiedDiscountPercent ?? 0)),
      };
    case "ALL_OFFERS":
      return {
        intent,
        cards: eligible
          .filter(
            (c) =>
              c.entityType === "OFFER" ||
              c.entityType === "WHOLESALE_OFFER" ||
              c.pricing?.classification === "VERIFIED_DISCOUNT" ||
              c.pricing?.classification === "UNVERIFIED_PROMO_PRICE" ||
              c.pricing?.classification === "BUNDLE_OFFER" ||
              c.pricing?.classification === "WHOLESALE_PRICE",
          )
          .sort(byPriceAsc),
      };
    case "CHEAP_PRICE":
      return {
        intent,
        cards: [...eligible].sort(byPriceAsc),
      };
    default:
      return { intent, cards: eligible };
  }
}

export interface OfferComparisonRow {
  cardId: string;
  title: string;
  sellerName?: string;
  classification: PricingClassification | "UNSPECIFIED";
  unitPriceLabel: string;
  unitPriceMinor?: number;
  minOrderQuantity?: number;
  calculableTotalLabel?: string;
  calculableTotalMinor?: number;
  verifiedDiscountPercent?: number;
  expiresAt?: string;
  extras: string[];
}

export interface OfferComparisonResult {
  comparableCurrency: boolean;
  currency?: string;
  rows: OfferComparisonRow[];
  lowestUnitPriceCardId?: string;
  noteAr: string;
}

/**
 * Compares 2+ real offer/product cards using verified fields only.
 * Never invents shipping fees, stock, reliability, or cross-currency conversions.
 */
export function compareUniversalOffers(cards: readonly UniversalCardSpec[]): OfferComparisonResult {
  const currencies = new Set(cards.map((c) => c.pricing?.currency).filter(Boolean));
  const comparableCurrency = currencies.size <= 1;
  const currency = currencies.size === 1 ? [...currencies][0] : undefined;

  const rows: OfferComparisonRow[] = cards.map((card) => {
    const p = card.pricing;
    const moq = p?.minOrderQuantity;
    const scale = p?.minorUnitScale ?? 2;
    // Totals are server facts (G-07 S3): the browser never multiplies price × quantity.
    const calculableTotalMinor = p?.serverTotalMinor;
    return {
      cardId: card.id,
      title: card.title,
      sellerName: card.sellerName,
      classification: p?.classification ?? "UNSPECIFIED",
      unitPriceLabel: p?.displayLabel ?? "غير محدد",
      unitPriceMinor: p?.currentPriceMinor,
      minOrderQuantity: moq,
      ...(calculableTotalMinor !== undefined
        ? {
            calculableTotalMinor,
            calculableTotalLabel: formatMinorPrice(calculableTotalMinor, scale, p?.currency),
          }
        : {}),
      verifiedDiscountPercent: p?.verifiedDiscountPercent,
      expiresAt: card.offerMeta?.expiresAt,
      extras: card.offerMeta?.bundleExtras ?? [],
    };
  });

  let lowestUnitPriceCardId: string | undefined;
  if (comparableCurrency) {
    const priced = rows.filter((r) => typeof r.unitPriceMinor === "number");
    if (priced.length > 0) {
      priced.sort((a, b) => a.unitPriceMinor! - b.unitPriceMinor!);
      lowestUnitPriceCardId = priced[0]!.cardId;
    }
  }

  return {
    comparableCurrency,
    currency,
    rows,
    lowestUnitPriceCardId,
    noteAr: comparableCurrency
      ? "تعتمد المقارنة على الأسعار والشروط المعلنة فقط؛ لا تُفترض رسوم شحن أو توفر غير موثّق."
      : "تختلف العملات بين العروض ولا يتم تحويلها تلقائيًا؛ قارن كل عرض بعملته الأصلية.",
  };
}
