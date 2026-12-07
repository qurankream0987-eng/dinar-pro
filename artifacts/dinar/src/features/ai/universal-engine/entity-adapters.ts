import { conversationActionMessage } from "@workspace/api-zod/conversation-runtime";
import type { DraftReview } from "../SellerDraftInsight";
import type { BusinessPayload } from "../business-types";

export interface AdaptableListing {
  id: string;
  title: string;
  description?: string | null;
  category?: string | null;
  unitPrice?: string | number | null;
  currency?: string | null;
  pricingMode?: string | null;
  fulfilmentType?: string | null;
  city?: string | null;
  area?: string | null;
  sellerName?: string | null;
  imageUrl?: string | null;
  imageUrls?: string[] | null;
  availableQuantity?: number | null;
  reservedQuantity?: number | null;
  attributes?: Record<string, unknown> | null;
}
import {
  entityLabelFor,
  UniversalCardSpecSchema,
  type UniversalCardAction,
  type UniversalCardSpec,
  type UniversalEntityType,
  type UniversalSection,
} from "./universal-card-schema";
import { classifyOfferPricing } from "./offer-integrity";

/**
 * Server-to-Universal-Card Adapters (Sections 3A, 4, 5, 6).
 *
 * Converts REAL server payloads (`DraftReview`, `Listing`, `BusinessPayload`) into validated
 * `UniversalCardSpec` objects without inventing fields, prices, stock, or unsupported actions.
 */

export function detectEntityType(input: {
  category?: string | null;
  title?: string | null;
  description?: string | null;
  fulfilmentType?: string | null;
  attributes?: Record<string, unknown> | null;
  businessType?: string | null;
}): UniversalEntityType {
  const haystack = [
    input.businessType,
    input.category,
    input.title,
    input.description,
    input.attributes?.specialty,
    input.attributes?.cuisine,
    input.attributes?.offerType,
  ]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join(" ")
    .toLowerCase();

  if (/(?:جمله|جملة|بالجمله|بالجملة|wholesale|bulk)/iu.test(haystack) || Number(input.attributes?.minOrderQuantity) > 1) {
    return "WHOLESALE_OFFER";
  }
  if (/(?:خصم|عرض خاص|تخفيض|discount|promo)/iu.test(haystack) || input.attributes?.originalPrice !== undefined) {
    return "OFFER";
  }
  if (/(?:عياده|عيادة|clinic)/iu.test(haystack)) return "CLINIC";
  if (/(?:طبيب|دكتور|اسنان|أسنان|dentist|doctor|medical)/iu.test(haystack)) return "DOCTOR";
  if (/(?:مطعم|مقهى|كافيه|وجبه|وجبة|مندي|شاورما|food|restaurant|cafe|bakery)/iu.test(haystack)) return "RESTAURANT";
  if (/(?:مطور|مبرمج|مصمم|مستقل|freelance|developer|designer|software)/iu.test(haystack)) return "FREELANCER";
  if (/(?:دوره|دورة|تدريب|كورس|course|training)/iu.test(haystack)) return "COURSE";
  if (/(?:شقه|شقة|فيلا|عقار|ارض|أرض|property|apartment|villa)/iu.test(haystack)) return "PROPERTY";
  if (/(?:سياره|سيارة|مركبه|مركبة|دراجة|vehicle|car)/iu.test(haystack)) return "VEHICLE";
  if (input.fulfilmentType === "SERVICE" || /(?:خدمه|خدمة|صيانه|صيانة|service)/iu.test(haystack)) return "SERVICE";
  if (input.businessType) return "STORE";
  return "PRODUCT";
}

function parsePriceToMinor(raw: unknown, scale = 2): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw * 10 ** scale);
  }
  if (typeof raw === "string") {
    const match = raw.replace(/,/g, "").match(/(\d+(?:\.\d{1,3})?)/);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > 0) return Math.round(n * 10 ** scale);
    }
  }
  return undefined;
}

/**
 * Adapts a REAL server `DraftReview` (Block F1 in `ConversationContent.tsx`) into a
 * `UniversalCardSpec` while preserving every field provenance, photo, missing field,
 * and server-authorized action.
 */
export function adaptDraftReviewToUniversalCard(input: {
  review: DraftReview;
  step?: string;
  photos?: string[];
  active?: boolean;
}): UniversalCardSpec {
  const { review, step, photos = [], active = false } = input;
  const known = review.fields.filter((f) => f.value !== null && f.value !== "");
  const byField = (name: string) => known.find((f) => f.field === name);

  const titleField = byField("title");
  const descField = byField("description");
  const catField = byField("category") ?? byField("categoryId");
  const priceField = byField("unitPrice");
  const cityField = byField("city");
  const areaField = byField("area");
  const fulfilmentField = byField("fulfilmentType");

  const entityType = detectEntityType({
    category: catField ? String(catField.value) : undefined,
    title: titleField ? String(titleField.value) : undefined,
    description: descField ? String(descField.value) : undefined,
    fulfilmentType: fulfilmentField ? String(fulfilmentField.value) : undefined,
  });
  const labels = entityLabelFor(entityType);

  const publishReview = step === "publish_review";
  const publicationStatus = publishReview
    ? "AWAITING_CONFIRMATION"
    : review.missingFields.length > 0
      ? "NEEDS_INFO"
      : "READY_FOR_PREVIEW";

  const sections: UniversalSection[] = [];
  const excluded = new Set(["title", "description", "unitPrice", "images", "city", "area"]);
  const specRows = known
    .filter((f) => !excluded.has(f.field))
    .map((f) => ({
      key: f.field,
      label: f.label,
      value: String(f.value).slice(0, 200),
      source: f.source,
      needsConfirmation: f.needsConfirmation,
    }));

  if (specRows.length > 0) {
    sections.push({ kind: "SPECS", label: "التفاصيل والمواصفات", rows: specRows });
  }
  if (cityField || areaField) {
    sections.push({
      kind: "HOURS_LOCATION",
      label: "الموقع",
      ...(cityField ? { city: String(cityField.value).slice(0, 100) } : {}),
      ...(areaField ? { area: String(areaField.value).slice(0, 100) } : {}),
    });
  }
  if (review.missingFields.length > 0) {
    sections.push({
      kind: "MISSING_FIELDS",
      label: "معلومات مطلوبة قبل النشر",
      fields: review.missingFields.map((m) => ({ field: m.field, label: m.label })),
    });
  }

  const actions: UniversalCardAction[] = [];
  if (active) {
    if (publishReview) {
      actions.push(
        { id: "confirm-publish", kind: "CONFIRM_PUBLISH", label: "تأكيد النشر", emphasis: "PRIMARY", supported: true, command: "نعم", testId: "draft-publish-confirm" },
        { id: "back-draft", kind: "EDIT_DRAFT", label: "رجوع للمسودة", emphasis: "SECONDARY", supported: true, command: "لا", testId: "draft-publish-back" },
      );
    } else {
      if (review.missingFields.length === 0) {
        actions.push({
          id: "publish-request",
          kind: "CONFIRM_PUBLISH",
          label: "نشر العرض",
          emphasis: "PRIMARY",
          supported: true,
          command: conversationActionMessage("PUBLISH_LISTING"),
          testId: "draft-publish",
        });
      }
      actions.push(
        { id: "edit-draft", kind: "EDIT_DRAFT", label: "تعديل المسودة", emphasis: "SECONDARY", supported: true, command: "أبي أعدل المسودة", testId: "draft-edit" },
        { id: "cancel-draft", kind: "CANCEL_DRAFT", label: "إلغاء المسودة", emphasis: "GHOST", supported: true, command: "إلغاء المسودة", testId: "draft-cancel" },
      );
    }
  }

  const priceDisplay = priceField ? String(priceField.value).slice(0, 80) : undefined;
  const priceMinor = priceField ? parsePriceToMinor(priceField.value) : undefined;

  return UniversalCardSpecSchema.parse({
    schemaVersion: 1,
    id: `draft-${titleField ? String(titleField.value).slice(0, 32) : "current"}`,
    entityType,
    entityLabelAr: labels.ar,
    entityLabelEn: labels.en,
    purpose: "DRAFT",
    publicationStatus,
    title: titleField ? String(titleField.value).slice(0, 180) : "مسودة إعلان بدون عنوان",
    ...(descField ? { description: String(descField.value).slice(0, 1200) } : {}),
    media: photos
      .filter((url) => /^(?:https:\/\/|\/)[^\s"'<>]+$/.test(url))
      .slice(0, 3)
      .map((url, idx) => ({ url, alt: idx === 0 ? "الصورة الرئيسية للإعلان" : `صورة الإعلان ${idx + 1}` })),
    ...(priceDisplay
      ? {
          pricing: {
            classification: "FIXED",
            displayLabel: priceDisplay,
            ...(priceMinor !== undefined ? { currentPriceMinor: priceMinor } : {}),
            referencePriceVerified: false,
          },
        }
      : {}),
    sections,
    actions,
    validation: {
      validForPublication: review.missingFields.length === 0,
      blockers: review.missingFields.map((m) => `ناقص: ${m.label}`),
      requiresImage: false,
      requiresContactAuthorization: false,
    },
    notice: "لن يُنشر العرض إلا بعد مراجعتك وتأكيد النشر.",
    state: "READY",
  });
}

/**
 * Adapts a REAL server `Listing` (from `LISTING_RESULTS` or `Search.tsx`) into a
 * `UniversalCardSpec`, strictly preserving real data and honest offer classification.
 */
export function adaptListingToUniversalCard(listing: AdaptableListing): UniversalCardSpec {
  const attrs = (listing.attributes ?? {}) as Record<string, unknown>;
  const entityType = detectEntityType({
    category: listing.category,
    title: listing.title,
    description: listing.description,
    fulfilmentType: listing.fulfilmentType,
    attributes: attrs,
  });
  const labels = entityLabelFor(entityType);

  const currentMinor = parsePriceToMinor(listing.unitPrice);
  const originalMinor = parsePriceToMinor(attrs.originalPrice ?? attrs.referencePrice);
  const moq = typeof attrs.minOrderQuantity === "number" && attrs.minOrderQuantity > 1 ? Math.floor(attrs.minOrderQuantity) : undefined;
  const qtyLimit = typeof attrs.quantityLimit === "number" && attrs.quantityLimit >= 1 ? Math.floor(attrs.quantityLimit) : undefined;
  const expiresAt = typeof attrs.expiresAt === "string" ? attrs.expiresAt : undefined;
  const bundleExtras = Array.isArray(attrs.bundleExtras)
    ? attrs.bundleExtras.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];

  const pricingResult = classifyOfferPricing({
    currentPriceMinor: currentMinor,
    originalPriceMinor: originalMinor,
    currency: listing.currency ?? undefined,
    // G-07 S1: the server keeps no price history yet, so no reference price is ever "verified".
    // Seller-entered attributes (referencePriceVerified, originalPrice) are claims, never evidence.
    referencePriceVerified: false,
    minOrderQuantity: moq,
    quantityLimit: qtyLimit,
    // G-07 S2: wholesale comes from the seller's structured minimum order, never from free-text words.
    isWholesale: moq !== undefined,
    bundleExtras,
    pricingModel:
      listing.pricingMode === "NEGOTIABLE"
        ? "NEGOTIABLE"
        : listing.pricingMode === "OPEN_TO_OFFERS"
          ? "QUOTE_REQUIRED"
          : "FIXED",
    expiresAt,
  });

  const sections: UniversalSection[] = [];
  const specRows = Object.entries(attrs)
    .filter(([k, v]) => !["originalPrice", "referencePrice", "referencePriceVerified", "bundleExtras", "expiresAt"].includes(k) && v !== null && v !== undefined && String(v).trim().length > 0)
    .slice(0, 12)
    .map(([key, value]) => ({
      key,
      label: key,
      value: String(value).slice(0, 200),
      source: "SERVER_FACT",
    }));

  if (specRows.length > 0) {
    sections.push({ kind: "SPECS", label: "المواصفات", rows: specRows });
  }
  if (listing.city || listing.area) {
    sections.push({
      kind: "HOURS_LOCATION",
      label: "الموقع",
      ...(listing.city ? { city: listing.city } : {}),
      ...(listing.area ? { area: listing.area } : {}),
    });
  }
  if (moq && pricingResult.pricing.displayLabel) {
    sections.push({
      kind: "WHOLESALE_TIERS",
      label: "تسعير الجملة",
      minOrderQuantity: moq,
      unitPriceLabel: pricingResult.pricing.displayLabel,
      conditions: [],
    });
  }
  if (bundleExtras.length > 0 || expiresAt || qtyLimit) {
    sections.push({
      kind: "OFFER_TERMS",
      label: "تفاصيل العرض",
      conditions: [],
      bundleExtras,
      ...(expiresAt ? { validityLabel: `سارٍ حتى ${expiresAt}` } : {}),
      ...(qtyLimit ? { quantityLimitLabel: `بحد أقصى ${qtyLimit} وحدة` } : {}),
    });
  }

  const remaining =
    listing.availableQuantity === null || listing.availableQuantity === undefined
      ? null
      : Math.max(0, listing.availableQuantity - (listing.reservedQuantity ?? 0));
  sections.push({
    kind: "AVAILABILITY",
    status: remaining === null ? "AVAILABLE" : remaining === 0 ? "OUT_OF_STOCK" : remaining <= 3 ? "LIMITED" : "AVAILABLE",
    label: remaining === null ? "متوفر" : remaining === 0 ? "غير متوفر حاليًا" : `متبقي ${remaining}`,
  });

  const mediaUrls = [listing.imageUrl, ...(listing.imageUrls ?? [])].filter(
    (u): u is string => typeof u === "string" && /^(?:https:\/\/|\/)[^\s"'<>]+$/.test(u),
  );

  return UniversalCardSpecSchema.parse({
    schemaVersion: 1,
    id: listing.id,
    entityType,
    entityLabelAr: labels.ar,
    entityLabelEn: labels.en,
    purpose: entityType === "OFFER" || entityType === "WHOLESALE_OFFER" ? "OFFER" : "DISCOVERY",
    publicationStatus: pricingResult.expired ? "UNAVAILABLE" : "PUBLISHED",
    title: listing.title.slice(0, 180),
    ...(listing.description ? { description: listing.description.slice(0, 1200) } : {}),
    sellerName: listing.sellerName || undefined,
    media: mediaUrls.slice(0, 6).map((url) => ({ url, alt: listing.title.slice(0, 200) })),
    pricing: pricingResult.pricing,
    ...(expiresAt || bundleExtras.length > 0
      ? {
          offerMeta: {
            expired: pricingResult.expired,
            conditions: [],
            bundleExtras,
            ...(expiresAt ? { expiresAt } : {}),
          },
        }
      : {}),
    sections,
    actions: [
      { id: `view-${listing.id}`, kind: "VIEW_DETAILS", label: listing.fulfilmentType === "SERVICE" ? "تفاصيل الخدمة" : "عرض التفاصيل", emphasis: "SECONDARY", supported: true },
    ],
    state: "READY",
  });
}

/**
 * Adapts a REAL `BusinessPayload` (D3-A) using ONLY server fields and `allowedActions`.
 */
export function adaptBusinessToUniversalCard(business: BusinessPayload, active = false): UniversalCardSpec {
  const entityType = detectEntityType({
    businessType: business.businessType ?? business.businessTypeLabel,
    title: business.businessName ?? business.name,
    description: business.description,
  });
  const labels = entityLabelFor(entityType);
  const allowed = new Set(business.allowedActions ?? []);
  const isPublished = business.status === "ACTIVE" || business.status === "PUBLISHED";

  const sections: UniversalSection[] = [];
  const rows: { key: string; label: string; value: string }[] = [];
  if (business.businessTypeLabel) rows.push({ key: "type", label: "النوع", value: business.businessTypeLabel });
  if (business.status) rows.push({ key: "status", label: "الحالة", value: business.status });
  if (business.summary) {
    rows.push({ key: "total", label: "إجمالي العناصر", value: String(business.summary.total) });
    rows.push({ key: "published", label: "العناصر المنشورة", value: String(business.summary.published) });
  }
  if (rows.length > 0) sections.push({ kind: "SPECS", label: "ملخص النشاط", rows });
  if (business.missingField) {
    sections.push({
      kind: "MISSING_FIELDS",
      label: "معلومات مطلوبة",
      fields: [{ field: business.missingField, label: business.prompt ?? business.missingField }],
    });
  }

  const actions: UniversalCardAction[] = [];
  if (active && !isPublished) {
    if (allowed.has("PUBLISH")) {
      actions.push({ id: "publish", kind: "CONFIRM_PUBLISH", label: "تأكيد ونشر المتجر", emphasis: "PRIMARY", supported: true, command: "انشر المتجر" });
    } else if (allowed.has("ACTIVATE") || allowed.has("CONFIRM")) {
      actions.push({ id: "activate", kind: "CONFIRM_PUBLISH", label: "تشغيل النشاط", emphasis: "PRIMARY", supported: true, command: "أكد" });
    }
    if (allowed.has("CANCEL")) {
      actions.push({ id: "cancel", kind: "CANCEL_DRAFT", label: "إلغاء", emphasis: "SECONDARY", supported: true, command: "إلغاء" });
    }
  }

  return UniversalCardSpecSchema.parse({
    schemaVersion: 1,
    id: business.businessId ?? `biz-${business.view}`,
    entityType,
    entityLabelAr: labels.ar,
    entityLabelEn: labels.en,
    purpose: isPublished ? "DETAIL" : "DRAFT",
    publicationStatus: isPublished ? "PUBLISHED" : business.missingField ? "NEEDS_INFO" : "DRAFT",
    title: (business.businessName ?? business.name ?? "نشاط على جاسم").slice(0, 180),
    ...(business.description ? { description: business.description.slice(0, 1200) } : {}),
    sellerVerified: business.verificationStatus === "VERIFIED",
    media: [],
    sections,
    actions,
    state: business.stale ? "UNAVAILABLE" : "READY",
  });
}
