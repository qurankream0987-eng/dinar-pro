import {
  CardEnvelopeSchema,
  actionLifecycleState,
  type CardEnvelope,
  type CardEnvelopeInput,
  type SurfaceState,
} from "@workspace/api-zod/surface-composition";
import {
  conversationSemanticSurfacesForToken,
  type ConversationSurfaceToken,
} from "@workspace/api-zod/conversation-runtime";
import { logger } from "../lib/logger";

/**
 * Builds the card envelope from server state only. Every value here is either a record the
 * server just wrote (result set, action ledger, negotiation, payload status) or a derivation of
 * those records; nothing is read from the model output beyond the typed payload the tools built.
 */

const statusToken = (value: unknown): string | undefined =>
  typeof value === "string" && /^[A-Z][A-Z_]{0,39}$/.test(value) ? value : undefined;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const instant = (value: unknown): Date | undefined => {
  const candidate = text(value);
  if (!candidate) return undefined;
  const date = new Date(candidate);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

const LABELS: Record<string, string> = {
  EXTERNAL_COMMERCE_CARD: "عروض وروابط مزوّدين خارجيين",
  PRODUCT_RESULT_CARD: "نتائج العروض",
  LISTING_DETAIL_CARD: "تفاصيل العرض",
  SERVICE_RESULT_CARD: "نتائج الخدمات",
  SEARCH_RESULTS_RAIL: "نتائج البحث",
  CHECKOUT_CONFIRMATION: "مراجعة الشراء",
  CONFIRMATION_CARD: "مراجعة التأكيد",
  CART_SURFACE: "السلة",
  ORDER_STATUS_CARD: "حالة الطلب",
  TRACKING_CARD: "تتبع الطلب",
  COMPARISON_SURFACE: "مقارنة العروض",
  NEGOTIATION_SURFACE: "عرض السعر",
  INQUIRY_SURFACE: "استفسار عن عرض",
  DELIVERY_CARD: "التوصيل",
  PROMOTION_CARD: "الترويج",
  EMPLOYMENT_SURFACE: "الوظائف",
  DRIVER_SURFACE: "العمل والتوصيل",
  PROVIDER_SURFACE: "اتصال المزود",
  ASSISTANT_ADVICE_CARD: "نصيحة المساعد",
  PERSONAL_INTELLIGENCE: "معلوماتك الشخصية",
  MARKET_SELECTOR_CARD: "اختيار السوق",
  MARKET_PULSE_CARD: "حركة السوق",
  DINAR_BUSINESS_CARD: "أعمال جاسم",
  AI_USAGE_CARD: "استخدام الذكاء",
  AI_PLANS_CARD: "خطط الذكاء",
  LISTING_DRAFT_CARD: "مسودة الإعلان",
  PUBLISHED_LISTING_CARD: "إعلان منشور",
  MY_LISTINGS_RAIL: "إعلاناتي",
  AUTH_CARD: "تسجيل الدخول",
  WORKFLOW_SURFACE: "متابعة",
  EMPTY_RESULT_CARD: "لا توجد نتائج",
  ERROR_CARD: "تنبيه",
  TUTORIAL_VIDEO_CARD: "شرح مصور",
  CATALOG_IMPORT_CARD: "منتجات من ملف PDF",
  PRODUCT_CONTROL_SURFACE: "التحكم بالمنتج",
  VISION_SELLER_SURFACE: "مساعدة صور البائع",
  BUSINESS_SETUP: "إعداد النشاط",
  BUSINESS_PROFILE_REVIEW: "مراجعة النشاط",
  BUSINESS_PROFILE: "نشاطي",
  BUSINESS_CATALOG: "منتجات النشاط",
  BUSINESS_CATALOG_DRAFT: "مسودات المنتجات",
  BUSINESS_LISTING_REVIEW: "مراجعة تغيير المنتج",
  BUSINESS_ORDERS: "طلبات النشاط",
  BUSINESS_INSIGHTS: "أداء النشاط",
  BUSINESS_DIRECTORY: "أنشطة وعيادات ومزودو خدمات",
  SELLER_CONTACT: "تواصل مع البائع",
  DRIVER_DIRECTORY: "مندوبو توصيل",
  SALE_CONFIRMATION: "تأكيدات البيع",
  REQUEST_BOARDS: "عروض الأسعار وطلبات الخدمات",
};

function purchaseCapabilities(review: Record<string, unknown>): string[] {
  if (review.status !== "PENDING") return [];
  switch (review.stage) {
    case "PAYMENT":
      return ["CONFIRM", "PAYMENT_METHOD", "CANCEL"];
    case "ORDER":
      return ["CONFIRM", "FULFILMENT", "CANCEL"];
    default:
      return ["CONFIRM", "CONTINUE", "CANCEL"];
  }
}

function negotiationCapabilities(negotiation: Record<string, unknown>): string[] {
  const view = text(negotiation.view);
  const status = text(negotiation.status);
  if (view === "REVIEW") {
    if (status !== "PENDING") return [];
    switch (negotiation.action) {
      case "SEND_NEGOTIATION_OFFER":
        return ["SEND", "EDIT", "CANCEL"];
      case "REQUEST_BEST_PRICE":
        return ["SEND", "CANCEL"];
      default:
        return ["CONFIRM", "REJECT", "CANCEL"];
    }
  }
  if (view === "LIST") {
    const items = Array.isArray(negotiation.items) ? negotiation.items : [];
    // A buyer's counter waits for an answer as much as a seller's open offer.
    const answerable = (item: Record<string, unknown> | undefined | null) =>
      (item?.role === "SELLER" && item.status === "OPEN") || (item?.role === "BUYER" && item.status === "COUNTERED");
    return items.some((item) => answerable(record(item)))
      ? ["ACCEPT", "REJECT"]
      : [];
  }
  if (view === "HYPOTHETICAL") return negotiation.canOffer === true ? ["OFFER"] : [];
  if (view === "STATUS") {
    const decisions = Array.isArray(negotiation.decisions) ? negotiation.decisions : [];
    const capabilities = decisions
      .filter((decision): decision is string => typeof decision === "string" && /^[A-Z][A-Z_]{0,39}$/.test(decision))
      .slice(0, 8);
    if (negotiation.role === "BUYER" && status === "ACCEPTED" && negotiation.ordered !== true)
      capabilities.push("ORDER");
    return capabilities;
  }
  return [];
}

export type CardEnvelopeSource = {
  conversationId: string;
  marketId: string;
  currency?: string;
  /** SURFACE token, or absent for a listing result rail. */
  token?: string;
  presentation?: string;
  resultSetId: string;
  /** The task the card belongs to. Comes from the stored task snapshot, never from the model. */
  taskId?: string;
  /** C2: the version of that task's state this card shows (task updatedAtSeq or draft count). */
  taskSeq?: number;
  payload: Record<string, unknown>;
  sourceTimestamp: Date;
  expiresAt?: Date | null;
  /**
   * Evidence about the data the card shows, from the caller that knows how it got it. Omitted, the
   * data state is UNKNOWN: a refresh policy or a timestamp alone never makes a card LIVE.
   *   LIVE     — the caller read or revalidated the source records for this presentation;
   *   SNAPSHOT — the caller is showing a stored copy.
   * Either becomes STALE when `expiresAt` (the stored record's expiry) is at or before `checkedAt`.
   */
  data?: {
    freshness: "LIVE" | "SNAPSHOT";
    /** When this system read or assembled the data shown. */
    retrievedAt?: Date;
    /** When the authoritative record last changed, if known. */
    sourceUpdatedAt?: Date;
    /** When the source was last checked, if known. */
    verifiedAt?: Date;
    /** The moment the expiry is compared against (defaults to sourceTimestamp). */
    checkedAt?: Date;
  };
};

/** The opaque token a client sends back to name this card's result set (decoded server-side only). */
export function cardReferenceToken(resultSetId: string, surfaceType: string): string | undefined {
  const token = `rs1.${resultSetId}.${surfaceType}`;
  return /^rs1\.[A-Za-z0-9-]{1,80}\.[A-Z][A-Z0-9_]{0,63}$/.test(token) ? token : undefined;
}

/** Decodes a client-sent reference token; anything malformed is no reference at all. */
export function parseCardReferenceToken(token: unknown): { resultSetId: string; surfaceId: string } | undefined {
  if (typeof token !== "string") return undefined;
  const match = /^rs1\.([A-Za-z0-9-]{1,80})\.([A-Z][A-Z0-9_]{0,63})$/.exec(token);
  return match ? { resultSetId: match[1]!, surfaceId: `${match[1]}:${match[2]}` } : undefined;
}

function dataStateOf(source: CardEnvelopeSource): NonNullable<CardEnvelope["data"]> {
  const evidence = source.data;
  if (!evidence) return { freshness: "UNKNOWN" };
  const checkedAt = evidence.checkedAt ?? source.sourceTimestamp;
  const expired = source.expiresAt ? source.expiresAt.getTime() <= checkedAt.getTime() : false;
  const iso = (date: Date | undefined) => (date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined);
  const retrievedAt = iso(evidence.retrievedAt);
  const sourceUpdatedAt = iso(evidence.sourceUpdatedAt);
  const verifiedAt = iso(evidence.verifiedAt);
  return {
    freshness: expired ? "STALE" : evidence.freshness,
    ...(retrievedAt ? { retrievedAt } : {}),
    ...(sourceUpdatedAt ? { sourceUpdatedAt } : {}),
    ...(verifiedAt ? { verifiedAt } : {}),
  };
}

function semanticType(source: CardEnvelopeSource): string {
  if (source.token) {
    const [semantic] = conversationSemanticSurfacesForToken(source.token as ConversationSurfaceToken);
    if (semantic) return semantic;
    return source.token;
  }
  return source.presentation === "DETAILS" ? "LISTING_DETAIL_CARD" : "PRODUCT_RESULT_CARD";
}

function lifecycleOf(payload: Record<string, unknown>): { lifecycle: SurfaceState; resource?: string } {
  const business = record(payload.business);
  if (business) {
    const status = text(business.status);
    if (text(business.pendingActionId)) return { lifecycle: "PENDING_REVIEW", resource: statusToken(status) };
    if (business.stale === true) return { lifecycle: "EXPIRED", resource: statusToken(status) };
    return { lifecycle: "READY", resource: statusToken(status) };
  }
  const purchase = record(payload.purchaseReview);
  if (purchase) {
    const status = text(purchase.status);
    return { lifecycle: actionLifecycleState(status ?? ""), resource: statusToken(status) };
  }
  const negotiation = record(payload.negotiation);
  if (negotiation) {
    const status = text(negotiation.status);
    const view = text(negotiation.view);
    if (view === "REVIEW") return { lifecycle: actionLifecycleState(status ?? ""), resource: statusToken(status) };
    if (status === "EXPIRED") return { lifecycle: "EXPIRED", resource: statusToken(status) };
    if (view === "UNAVAILABLE") return { lifecycle: "UNAVAILABLE", resource: statusToken(status) };
    return { lifecycle: "READY", resource: statusToken(status) };
  }
  const preview = record(payload.managementPreview);
  if (preview) {
    const status = text(preview.status);
    return { lifecycle: actionLifecycleState(status ?? ""), resource: statusToken(status) };
  }
  return { lifecycle: "READY" };
}

function resourceOf(source: CardEnvelopeSource): { kind: CardEnvelopeInput["resource"]["kind"]; id?: string } {
  const payload = source.payload;
  const negotiation = record(payload.negotiation);
  const purchase = record(payload.purchaseReview);
  const inquiry = record(payload.inquiry);
  const resourceId = text(payload.resourceId);
  const business = record(payload.business);
  if (business && text(business.businessId)) return { kind: "BUSINESS", id: text(business.businessId) };
  if (payload.universalCards) return { kind: "PROVIDER" };
  if (payload.control) return { kind: "CONTROL" };
  if (payload.delivery) return { kind: "DELIVERY" };
  if (payload.employment) return { kind: "EMPLOYMENT" };
  if (payload.promotion) return { kind: "PROMOTION" };
  if (payload.driver) return { kind: "DRIVER" };
  if (payload.provider) return { kind: "PROVIDER" };
  if (negotiation) {
    const negotiationId = text(negotiation.negotiationId);
    if (negotiationId) return { kind: "NEGOTIATION", id: negotiationId };
    const listingId = text(negotiation.listingId) ?? resourceId;
    return listingId ? { kind: "LISTING", id: listingId } : { kind: "NONE" };
  }
  if (purchase) {
    const orderId = text(purchase.orderId);
    if (orderId) return { kind: "ORDER", id: orderId };
    const listingId = text(purchase.listingId) ?? resourceId;
    return listingId ? { kind: "LISTING", id: listingId } : { kind: "NONE" };
  }
  if (inquiry) {
    const listingId = text(inquiry.listingId) ?? resourceId;
    return listingId ? { kind: "LISTING", id: listingId } : { kind: "NONE" };
  }
  if (source.token === "CART") return { kind: "CART" };
  if (source.token === "MARKET_SELECTOR" || source.token === "MARKET") return { kind: "MARKET" };
  if (source.token?.includes("ORDER")) return resourceId ? { kind: "ORDER", id: resourceId } : { kind: "ORDER" };
  if (resourceId) return { kind: "LISTING", id: resourceId };
  const resourceIds = Array.isArray(payload.resourceIds) ? payload.resourceIds.filter((id): id is string => typeof id === "string") : [];
  if (source.presentation === "DETAILS" && resourceIds.length === 1) return { kind: "LISTING", id: resourceIds[0] };
  if (resourceIds.length === 1) return { kind: "LISTING", id: resourceIds[0] };
  if (source.presentation) return { kind: "LISTING" };
  return { kind: "NONE" };
}

/** Builds the envelope and validates it before it can reach a block; an invalid one is omitted. */
export function buildCardEnvelope(source: CardEnvelopeSource): CardEnvelope | null {
  const payload = source.payload;
  const purchase = record(payload.purchaseReview);
  const negotiation = record(payload.negotiation);
  const preview = record(payload.managementPreview);
  const business = record(payload.business);
  const surfaceType = semanticType(source);
  const status = lifecycleOf(payload);

  const reviewExpiry = instant(purchase?.expiresAt) ?? instant(negotiation?.expiresAt);
  const expiresAt = reviewExpiry ?? (source.expiresAt ?? undefined);
  const lifecycle: SurfaceState =
    status.lifecycle === "PENDING_REVIEW" && expiresAt && expiresAt.getTime() <= source.sourceTimestamp.getTime()
      ? "EXPIRED"
      : status.lifecycle;

  const pendingReviewId = (() => {
    if (lifecycle !== "PENDING_REVIEW") return undefined;
    if (business) return text(business.pendingActionId);
    if (purchase) return text(purchase.actionId);
    if (negotiation && text(negotiation.view) === "REVIEW") return text(negotiation.actionId);
    if (preview && text(preview.status) === "PENDING") return text(preview.previewId);
    return undefined;
  })();

  const policyReview = record(payload.policyReview);
  let allowedActions: string[] | undefined;
  if (payload.universalCards) {
    allowedActions = ["EXTERNAL_LINK"];
  } else if (business) {
    const listed = Array.isArray(business.allowedActions) ? business.allowedActions : [];
    allowedActions = listed.filter((action): action is string => typeof action === "string" && /^[A-Z][A-Z0-9_]{0,39}$/.test(action)).slice(0, 12);
  }
  else if (purchase) allowedActions = lifecycle === "PENDING_REVIEW" && status.lifecycle === "PENDING_REVIEW" ? purchaseCapabilities(purchase) : [];
  else if (negotiation) allowedActions = lifecycle === "PENDING_REVIEW" && status.lifecycle === "PENDING_REVIEW" ? negotiationCapabilities(negotiation) : text(negotiation.view) === "REVIEW" ? [] : negotiationCapabilities(negotiation);
  else if (preview) allowedActions = lifecycle === "PENDING_REVIEW" ? ["CONFIRM", "CANCEL"] : [];
  else if (policyReview) allowedActions = policyReview.view === "REVIEW" ? ["ACCEPT", "DECLINE"] : [];
  else allowedActions = undefined;

  const resource = resourceOf(source);
  const role =
    business
      ? "SELLER"
      : negotiation?.role === "BUYER" || negotiation?.role === "SELLER"
      ? negotiation.role
      : purchase
        ? "BUYER"
        : undefined;

  const pending = lifecycle === "PENDING_REVIEW" && pendingReviewId !== undefined;
  const refresh =
    pending
      ? "SSE"
      : source.presentation || resource.id || purchase || negotiation || payload.control || preview || business
        ? "REFETCH"
        : "RESTORE";

  const envelope = {
    schemaVersion: 1 as const,
    surfaceType,
    surfaceId: `${source.resultSetId}:${surfaceType}`,
    resource,
    conversationId: source.conversationId,
    ...(source.taskId ? { taskId: source.taskId } : {}),
    ...(source.taskId && source.taskSeq !== undefined ? { taskSeq: source.taskSeq } : {}),
    context: {
      ...(role ? { role } : {}),
      marketId: source.marketId,
      ...(source.currency ? { currency: source.currency } : {}),
    },
    status: { lifecycle, ...(status.resource ? { resource: status.resource } : {}) },
    ...(allowedActions ? { allowedActions } : {}),
    ...(pendingReviewId ? { pendingReviewId } : {}),
    ...(pending && expiresAt ? { expiresAt: expiresAt.toISOString() } : {}),
    refresh: { strategy: refresh },
    sourceTimestamp: source.sourceTimestamp.toISOString(),
    data: dataStateOf(source),
    // Only a listing result rail is something «الثاني» can point at; the client sends it back.
    ...(!source.token && cardReferenceToken(source.resultSetId, surfaceType)
      ? { referenceToken: cardReferenceToken(source.resultSetId, surfaceType) }
      : {}),
    accessibility: {
      label: LABELS[surfaceType] ?? "بطاقة المحادثة",
      ...(pending ? { description: "بانتظار قرارك." } : {}),
    },
  };
  const parsed = CardEnvelopeSchema.safeParse(envelope);
  if (!parsed.success) {
    // A dropped card must be visible: the block still renders its legacy composition.
    logger.warn({ event: "card_envelope_invalid", surfaceType, issues: parsed.error.issues }, "card envelope omitted");
    return null;
  }
  return parsed.data;
}
