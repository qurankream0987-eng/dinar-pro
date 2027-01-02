/**
 * Central notification event catalog for Jassim (PR N-2, including 2026-12-22 amendments).
 *
 * Rules:
 * - Arabic only, short lock-screen-safe templates (title <= 40 chars, body <= 90 chars).
 * - Never includes message text, phone numbers, emails, addresses, or money amounts.
 * - Listing/ad name may appear truncated to 30 chars and sanitized.
 * - Never mentions any billing provider name (e.g. Whop) in user-facing text.
 * - promo.budget_low is intentionally omitted (deferred with CPC).
 * - bird.prize_delivery reuses order/delivery templates later behind an off flag.
 * - Every link is produced by @workspace/global helpers and validated by safeDeepLink.
 */
import {
  adminSurfaceLink,
  adsSurfaceLink,
  connectSurfaceLink,
  dealThreadLink,
  OFFERS_SURFACE_LINK,
  orderSurfaceLink,
  DELIVERIES_SURFACE_LINK,
  PUSH_FALLBACK_LINK,
  planSurfaceLink,
  safeDeepLink,
} from "@workspace/global";
import type { PushCategory } from "./push";

export type NotifyCategory = "deals" | "orders" | "ads" | "billing" | "admin";
export type NotifyPriority = "urgent" | "normal" | "digest";
export type NotifyChannel = "P" | "B" | "C";

export type NotifyEventKey =
  // deals
  | "deal.message_new"
  | "deal.buyer_interest"
  | "deal.offer_new"
  | "deal.offer_answered"
  | "deal.agreement_pending"
  | "deal.agreement_confirmed"
  | "deal.cliq_marked_sent"
  | "deal.cliq_confirmed"
  | "deal.reminder_no_reply"
  | "deal.closing_soon"
  | "deal.dispute_opened"
  | "deal.dispute_settled"
  | "deal.dispute_closing_soon"
  | "deal.dispute_closed"
  // orders & delivery & Connect (behind DINAR_PUSH_ORDERS + DINAR_CONNECT_ENABLED)
  | "order.created"
  | "order.accepted"
  | "order.rejected"
  | "order.payment_failed"
  | "order.paid"
  | "delivery.requested"
  | "delivery.declined"
  | "delivery.assigned"
  | "delivery.fare_offered"
  | "delivery.problem"
  | "delivery.at_pickup"
  | "delivery.ready"
  | "ride.requested"
  | "ride.update"
  | "delivery.fare_accepted"
  | "delivery.picked_up"
  | "delivery.delayed"
  | "delivery.arriving"
  | "delivery.delivered"
  | "delivery.failed"
  | "delivery.returned"
  | "order.cancelled"
  | "order.refunded"
  | "order.awaiting_receipt"
  | "order.disputed"
  | "connect.tool_needs_approval"
  | "connect.credential_expired"
  | "connect.webhook_failing"
  | "connect.trial_ended"
  | "connect.manual_link_expiring"
  // ads & bird (behind DINAR_PUSH_ADS)
  | "ad.published"
  | "ad.rejected"
  | "ad.expiring_soon"
  | "ad.expired"
  | "ad.paused"
  | "promo.started"
  | "promo.ended"
  | "ad.daily_stats"
  | "bird.won"
  // billing (behind DINAR_PUSH_BILLING)
  | "billing.activated"
  | "billing.renewal_soon"
  | "billing.payment_failed"
  | "billing.expired"
  | "quota.near_limit"
  // admin (behind DINAR_PUSH_ADMIN, OWNER_IDS only)
  | "ai.spend_80"
  | "ai.spend_100"
  | "ai.provider_limit"
  | "admin.webhook_errors"
  | "admin.server_errors"
  | "admin.daily_health"
  | "admin.report_new"
  | "admin.waiting";

export type NotifyEventData = {
  inquiryId?: string;
  orderId?: string;
  adId?: string;
  integrationId?: string;
  listingTitle?: string;
  planName?: string;
  /** Optional role override for dual-recipient copy (e.g. delivery.picked_up seller vs buyer). */
  recipientRole?: "buyer" | "seller";
  /** Optional count for collapsed deal messages. */
  count?: number;
};

export type NotifyEventSpec = {
  category: NotifyCategory;
  legacyPushCategory: PushCategory;
  channels: readonly NotifyChannel[];
  priority: NotifyPriority;
  /** Feature flags that must all equal "true" (in addition to DINAR_PUSH). */
  requiredFlags: readonly string[];
  entityField?: keyof Pick<NotifyEventData, "inquiryId" | "orderId" | "adId" | "integrationId">;
  /** Collapse tag builder (e.g. per deal thread). */
  tag?: (data: NotifyEventData) => string | undefined;
  title: (data: NotifyEventData) => string;
  body: (data: NotifyEventData) => string;
  link: (data: NotifyEventData) => string;
  /** Admin-only events are restricted to OWNER_IDS. */
  ownerOnly?: boolean;
  /** Optional event disabled by default until user opts in (e.g. ad.daily_stats). */
  defaultOptIn?: boolean;
  /** Deal messages collapse via tag with an incrementing count instead of being deduped/dropped. */
  collapseMessages?: boolean;
};

/** Maps existing PR #50 deal template keys to the central catalog without changing behavior. */
export const LEGACY_DEAL_EVENT_MAP = {
  DEAL_MESSAGE: "deal.message_new",
  DEAL_REMINDER: "deal.reminder_no_reply",
  DEAL_AGREEMENT: "deal.agreement_pending",
  DEAL_AGREED: "deal.agreement_confirmed",
  DEAL_EXPIRING: "deal.closing_soon",
  BUYER_INTEREST: "deal.buyer_interest",
} as const satisfies Record<string, NotifyEventKey>;

const TITLE_MAX = 40;
const BODY_MAX = 90;
const LABEL_MAX = 30;

/**
 * Strips phone numbers, emails, URLs, and currency amounts from listing/ad labels so
 * lock-screen notifications can never leak sensitive data even if a title contains them.
 */
export function sanitizeLabel(raw: string | undefined, fallback = "الإعلان"): string {
  if (!raw || typeof raw !== "string") return fallback;
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "")
    .replace(/\+?\d[\d\s\-()]{5,}\d/g, "")
    .replace(/\d+(?:[.,]\d+)?\s*(?:د\.?أ|دينار|ريال|درهم|دولار|JOD|USD|SAR|AED|KWD|\$)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > LABEL_MAX ? `${cleaned.slice(0, LABEL_MAX - 1).trim()}…` : cleaned;
}

const ad = (d: NotifyEventData) => sanitizeLabel(d.listingTitle, "الإعلان");
const plan = (d: NotifyEventData) => sanitizeLabel(d.planName, "خطتك");
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trim()}…` : text);

const dealTag = (d: NotifyEventData) => (d.inquiryId ? `deal:${d.inquiryId.toLowerCase()}` : undefined);

export function formatNewMessagesCount(count: number): string {
  const n = Math.max(1, Math.floor(count));
  if (n === 1) return "رسالة جديدة";
  if (n === 2) return "رسالتان جديدتان";
  if (n <= 10) return `${n} رسائل جديدة`;
  return `${n} رسالة جديدة`;
}

export const NOTIFY_CATALOG: Record<NotifyEventKey, NotifyEventSpec> = {
  // ─── Deals (exact PR #50 copy for existing events; zero listing names anywhere) ──
  "deal.message_new": {
    category: "deals",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_DEAL_THREAD"],
    entityField: "inquiryId",
    tag: dealTag,
    collapseMessages: true,
    title: (d) => (d.count && d.count > 1 ? clip(formatNewMessagesCount(d.count), TITLE_MAX) : "جاسم"),
    body: () => "رسالة جديدة في محادثة صفقة",
    link: (d) => dealThreadLink(d.inquiryId),
  },
  "deal.buyer_interest": {
    category: "deals",
    legacyPushCategory: "BUYER_INTEREST",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: [],
    entityField: "inquiryId",
    tag: dealTag,
    title: () => "جاسم",
    body: () => "مشترٍ مهتم بعرضك",
    link: (d) => dealThreadLink(d.inquiryId),
  },
  "deal.offer_new": {
    category: "deals",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: [],
    entityField: "inquiryId",
    tag: dealTag,
    title: () => "عرض سعر جديد",
    body: () => "عرض سعر ينتظر ردك في جاسم",
    link: () => OFFERS_SURFACE_LINK,
  },
  "deal.offer_answered": {
    category: "deals",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: [],
    entityField: "inquiryId",
    tag: dealTag,
    title: () => "ردّ على عرضك",
    body: () => "وصلك ردّ على عرض السعر في جاسم",
    link: () => OFFERS_SURFACE_LINK,
  },
  "deal.agreement_pending": {
    category: "deals",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_DEAL_THREAD"],
    entityField: "inquiryId",
    tag: dealTag,
    title: () => "جاسم",
    body: () => "اتفاق صفقة بانتظار تأكيدك",
    link: (d) => dealThreadLink(d.inquiryId),
  },
  "deal.agreement_confirmed": {
    category: "deals",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_DEAL_THREAD"],
    entityField: "inquiryId",
    tag: dealTag,
    title: () => "جاسم",
    body: () => "تم تأكيد اتفاق الصفقة",
    link: (d) => dealThreadLink(d.inquiryId),
  },
  "deal.cliq_marked_sent": {
    category: "deals",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_DEAL_THREAD"],
    entityField: "inquiryId",
    tag: dealTag,
    title: () => "المشتري حوّل المبلغ",
    body: () => "تأكد من تطبيق بنكك ثم أكّد الاستلام",
    link: (d) => dealThreadLink(d.inquiryId),
  },
  "deal.cliq_confirmed": {
    category: "deals",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_DEAL_THREAD"],
    entityField: "inquiryId",
    tag: dealTag,
    title: () => "تأكد الدفع",
    body: () => "البائع أكّد استلام المبلغ",
    link: (d) => dealThreadLink(d.inquiryId),
  },
  "deal.reminder_no_reply": {
    category: "deals",
    legacyPushCategory: "DEALS",
    channels: ["P"],
    priority: "normal",
    requiredFlags: ["DINAR_DEAL_THREAD"],
    entityField: "inquiryId",
    tag: dealTag,
    title: () => "جاسم",
    body: () => "محادثة صفقة بانتظار ردك",
    link: (d) => dealThreadLink(d.inquiryId),
  },
  "deal.closing_soon": {
    category: "deals",
    legacyPushCategory: "DEALS",
    channels: ["P"],
    priority: "normal",
    requiredFlags: ["DINAR_DEAL_THREAD"],
    entityField: "inquiryId",
    tag: dealTag,
    title: () => "جاسم",
    body: () => "محادثة صفقة ستُغلق قريبًا لعدم وجود رسائل",
    link: (d) => dealThreadLink(d.inquiryId),
  },
  "deal.dispute_opened": {
    category: "deals",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_DEAL_THREAD"],
    entityField: "inquiryId",
    tag: dealTag,
    title: () => "بلاغ عن مشكلة",
    body: () => "فُتحت بطاقة مشكلة في محادثة صفقة",
    link: (d) => dealThreadLink(d.inquiryId),
  },
  "deal.dispute_settled": {
    category: "deals",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_DEAL_THREAD"],
    entityField: "inquiryId",
    tag: dealTag,
    title: () => "تمت التسوية",
    body: () => "سُجّلت التسوية في محادثة صفقة",
    link: (d) => dealThreadLink(d.inquiryId),
  },
  "deal.dispute_closing_soon": {
    category: "deals",
    legacyPushCategory: "DEALS",
    channels: ["P"],
    priority: "normal",
    requiredFlags: ["DINAR_DEAL_THREAD"],
    entityField: "inquiryId",
    tag: dealTag,
    title: () => "البلاغ يُغلق قريبًا",
    body: () => "يُغلق البلاغ في محادثة الصفقة غدًا",
    link: (d) => dealThreadLink(d.inquiryId),
  },
  "deal.dispute_closed": {
    category: "deals",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_DEAL_THREAD"],
    entityField: "inquiryId",
    tag: dealTag,
    title: () => "أُغلق البلاغ",
    body: () => "انتهت مدة البلاغ في محادثة الصفقة",
    link: (d) => dealThreadLink(d.inquiryId),
  },

  // ─── Orders, delivery & Connect ───────────────────────────────────────────
  "order.created": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "طلب جديد",
    body: () => "طلب جديد بانتظار قبولك",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "order.accepted": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "قُبل طلبك",
    body: () => "افتح الطلب للتفاصيل",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "order.rejected": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "تعذّر تنفيذ طلبك",
    body: () => "افتح الطلب للتفاصيل",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "order.payment_failed": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "لم يكتمل الدفع",
    body: () => "اختر المحاولة مرة أخرى أو طريقة أخرى",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "order.paid": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "تم الدفع",
    body: () => "وصل تأكيد الدفع لطلب جديد",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "delivery.requested": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "طلب توصيل جديد",
    body: () => "افتح جاسم لتقبله أو تعتذر خلال نصف ساعة",
    // The carrier is not a party to the order: their own deliveries open.
    link: () => DELIVERIES_SURFACE_LINK,
  },
  "delivery.declined": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "اعتذر الموصّل",
    body: () => "افتح الطلب لتختار غيره",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "delivery.assigned": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "تم تعيين سائق",
    body: () => "سائق قبل توصيل الطلب",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "delivery.at_pickup": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "السائق وصل ليستلم الطلب",
    body: () => "جهّز الطلب وسلّمه له",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "ride.requested": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    title: () => "طلب مشوار جديد",
    body: () => "افتح جاسم لتقبله أو تعتذر خلال 10 دقائق",
    link: () => PUSH_FALLBACK_LINK,
  },
  "ride.update": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    title: () => "تحديث المشوار",
    body: () => "افتح جاسم لترى ما تغيّر في مشوارك",
    link: () => PUSH_FALLBACK_LINK,
  },
  "delivery.ready": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "طلبك جاهز",
    body: () => "جهّزه البائع. اطلب من ينقله بضغطة",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "delivery.problem": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "السائق عند العنوان وينتظر",
    body: () => "افتح الطلب لتتواصل معه أو تقرر ما يفعل",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "delivery.fare_offered": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "عرض السائق أجرته",
    body: () => "افتح الطلب لتقبل الأجرة أو ترفضها",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "delivery.fare_accepted": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "قُبلت أجرتك",
    body: () => "التوصيل لك الآن، افتح طلباتك لتبدأ",
    // The carrier is not a party to the order: their own deliveries open.
    link: () => DELIVERIES_SURFACE_LINK,
  },
  "delivery.picked_up": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: (d) => (d.recipientRole === "seller" ? "استُلم الغرض منك" : "السائق في الطريق إليك"),
    body: () => "افتح الطلب لمتابعة التوصيل",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "delivery.delayed": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "تأخّر الموعد",
    body: () => "الموعد الجديد في بطاقة الطلب",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "delivery.arriving": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P"],
    priority: "urgent",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "السائق قريب",
    body: () => "جهّز رمز التسليم",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "delivery.delivered": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "تم التسليم",
    body: () => "اكتمل الطلب",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "delivery.failed": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "تعذّر التسليم",
    body: () => "اختر موعدًا جديدًا أو الإلغاء",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "delivery.returned": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "رجع الطلب",
    body: () => "السبب والأجرة في البطاقة",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "order.cancelled": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "أُلغي الطلب",
    body: () => "افتح الطلب للتفاصيل",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "order.refunded": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "تم الاسترداد",
    body: () => "أكّد النشاط إعادة المبلغ",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "order.awaiting_receipt": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "هل استلمت طلبك؟",
    body: () => "سُجّل التسليم، أكّد الاستلام أو أبلغ عن مشكلة",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "order.disputed": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "orderId",
    title: () => "بلاغ على طلب",
    body: () => "الطرف الآخر أبلغ عن مشكلة، افتح الطلب للرد",
    link: (d) => orderSurfaceLink(d.orderId),
  },
  "connect.tool_needs_approval": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "integrationId",
    title: () => "أدوات بانتظار موافقتك",
    body: () => "راجع ما يستطيع جاسم فعله في نظامك",
    link: (d) => connectSurfaceLink(d.integrationId),
  },
  "connect.credential_expired": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "integrationId",
    title: () => "انقطع الربط",
    body: () => "أعد ربط حسابك لتستمر الطلبات",
    link: (d) => connectSurfaceLink(d.integrationId),
  },
  "connect.webhook_failing": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED", "DINAR_PUSH_ORDERS"],
    entityField: "integrationId",
    title: () => "تحديثات لا تصل",
    body: () => "نظامك لا يرسل حالات الطلبات",
    link: (d) => connectSurfaceLink(d.integrationId),
  },
  "connect.trial_ended": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED"],
    entityField: "integrationId",
    title: () => "انتهت تجربة Connect",
    body: () => "اشترك في Go أو Pro ليعود الربط",
    link: (d) => connectSurfaceLink(d.integrationId),
  },
  "connect.manual_link_expiring": {
    category: "orders",
    legacyPushCategory: "DEALS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_CONNECT_ENABLED"],
    entityField: "orderId",
    title: () => "رابط طلب لم يُفتح بعد",
    body: () => "ينتهي خلال ساعتين، أرسله لنشاطك",
    link: (d) => orderSurfaceLink(d.orderId),
  },

  // ─── Ads & Bird ───────────────────────────────────────────────────────────
  "ad.published": {
    category: "ads",
    legacyPushCategory: "LISTINGS",
    channels: ["B", "C"],
    priority: "normal",
    requiredFlags: ["DINAR_PUSH_ADS"],
    entityField: "adId",
    title: () => "إعلانك منشور",
    body: () => "أصبح إعلانك ظاهرًا الآن",
    link: (d) => adsSurfaceLink(d.adId),
  },
  "ad.rejected": {
    category: "ads",
    legacyPushCategory: "LISTINGS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_PUSH_ADS"],
    entityField: "adId",
    title: () => "إعلانك يحتاج تعديلًا",
    body: () => "السبب في البطاقة",
    link: (d) => adsSurfaceLink(d.adId),
  },
  "ad.expiring_soon": {
    category: "ads",
    legacyPushCategory: "LISTINGS",
    channels: ["P"],
    priority: "normal",
    requiredFlags: ["DINAR_PUSH_ADS"],
    entityField: "adId",
    title: () => "ينتهي إعلانك قريبًا",
    body: () => "ينتهي إعلانك خلال يومين",
    link: (d) => adsSurfaceLink(d.adId),
  },
  "ad.expired": {
    category: "ads",
    legacyPushCategory: "LISTINGS",
    channels: ["C"],
    priority: "normal",
    requiredFlags: ["DINAR_PUSH_ADS"],
    entityField: "adId",
    title: () => "توقف إعلانك",
    body: () => "يمكنك تجديده من البطاقة",
    link: (d) => adsSurfaceLink(d.adId),
  },
  "ad.paused": {
    category: "ads",
    legacyPushCategory: "LISTINGS",
    channels: ["C"],
    priority: "normal",
    requiredFlags: ["DINAR_PUSH_ADS"],
    entityField: "adId",
    title: () => "توقف إعلانك",
    body: () => "يمكنك تجديده من البطاقة",
    link: (d) => adsSurfaceLink(d.adId),
  },
  "promo.started": {
    category: "ads",
    legacyPushCategory: "LISTINGS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_PUSH_ADS"],
    entityField: "adId",
    title: () => "بدأ الترويج",
    body: () => "النتائج في البطاقة",
    link: (d) => adsSurfaceLink(d.adId),
  },
  "promo.ended": {
    category: "ads",
    legacyPushCategory: "LISTINGS",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_PUSH_ADS"],
    entityField: "adId",
    title: () => "انتهى الترويج",
    body: () => "النتائج في البطاقة",
    link: (d) => adsSurfaceLink(d.adId),
  },
  "ad.daily_stats": {
    category: "ads",
    legacyPushCategory: "LISTINGS",
    channels: ["C"],
    priority: "digest",
    requiredFlags: ["DINAR_PUSH_ADS"],
    defaultOptIn: false,
    title: () => "أداء إعلاناتك اليوم",
    body: () => "المشاهدات والاستفسارات في البطاقة",
    link: () => adsSurfaceLink(),
  },
  "bird.won": {
    category: "ads",
    legacyPushCategory: "LISTINGS",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_PUSH_ADS"],
    entityField: "adId",
    title: () => "فزت بجائزة",
    body: () => "افتح البطاقة لتأكيد عنوانك",
    link: (d) => adsSurfaceLink(d.adId),
  },

  // ─── Billing (provider-agnostic copy) ─────────────────────────────────────
  "billing.activated": {
    category: "billing",
    legacyPushCategory: "BILLING",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_PUSH_BILLING"],
    title: () => "اشتراكك مفعّل",
    body: () => "صارت مزايا خطتك الجديدة متاحة",
    link: () => planSurfaceLink(),
  },
  "billing.renewal_soon": {
    category: "billing",
    legacyPushCategory: "BILLING",
    channels: ["P"],
    priority: "normal",
    requiredFlags: ["DINAR_PUSH_BILLING"],
    title: () => "يتجدد اشتراكك قريبًا",
    body: () => "التجديد خلال 3 أيام",
    link: () => planSurfaceLink(),
  },
  "billing.payment_failed": {
    category: "billing",
    legacyPushCategory: "BILLING",
    channels: ["P", "B"],
    priority: "urgent",
    requiredFlags: ["DINAR_PUSH_BILLING"],
    title: () => "لم يتجدد اشتراكك",
    body: () => "حدّث طريقة الدفع",
    link: () => planSurfaceLink(),
  },
  "billing.expired": {
    category: "billing",
    legacyPushCategory: "BILLING",
    channels: ["P", "B"],
    priority: "normal",
    requiredFlags: ["DINAR_PUSH_BILLING"],
    title: () => "انتهى اشتراكك",
    body: () => "عدت إلى الخطة المجانية",
    link: () => planSurfaceLink(),
  },
  "quota.near_limit": {
    category: "billing",
    legacyPushCategory: "BILLING",
    channels: ["B"],
    priority: "normal",
    requiredFlags: ["DINAR_PUSH_BILLING"],
    title: () => "اقتربت من حدك اليومي",
    body: () => "بقي لك 20% من رسائل اليوم",
    link: () => planSurfaceLink(),
  },

  // ─── Admin (OWNER_IDS only) ───────────────────────────────────────────────
  "ai.spend_80": {
    category: "admin",
    legacyPushCategory: "ACCOUNT",
    channels: ["P"],
    priority: "urgent",
    requiredFlags: ["DINAR_PUSH_ADMIN"],
    ownerOnly: true,
    title: () => "سقف الإنفاق 80%",
    body: () => "استهلاك الذكاء الاصطناعي بلغ 80% من السقف",
    link: () => adminSurfaceLink(),
  },
  "ai.spend_100": {
    category: "admin",
    legacyPushCategory: "ACCOUNT",
    channels: ["P"],
    priority: "urgent",
    requiredFlags: ["DINAR_PUSH_ADMIN"],
    ownerOnly: true,
    title: () => "توقف المساعد",
    body: () => "بلغ الاستهلاك السقف الشهري",
    link: () => adminSurfaceLink(),
  },
  "ai.provider_limit": {
    category: "admin",
    legacyPushCategory: "ACCOUNT",
    channels: ["P"],
    priority: "urgent",
    requiredFlags: ["DINAR_PUSH_ADMIN"],
    ownerOnly: true,
    title: () => "مزود النموذج متوقف",
    body: () => "وصل المزود إلى حد الاستخدام",
    link: () => adminSurfaceLink(),
  },
  "admin.webhook_errors": {
    category: "admin",
    legacyPushCategory: "ACCOUNT",
    channels: ["P"],
    priority: "normal",
    requiredFlags: ["DINAR_PUSH_ADMIN"],
    ownerOnly: true,
    title: () => "أخطاء في Webhook",
    body: () => "تواقيع مرفوضة أو أحداث فاشلة",
    link: () => adminSurfaceLink(),
  },
  "admin.server_errors": {
    category: "admin",
    legacyPushCategory: "ACCOUNT",
    channels: ["P"],
    priority: "urgent",
    requiredFlags: ["DINAR_PUSH_ADMIN"],
    ownerOnly: true,
    title: () => "أعطال متكررة في جاسم",
    body: () => "اكتب لجاسم «صحة النظام» لترى التفاصيل",
    link: () => adminSurfaceLink(),
  },
  "admin.daily_health": {
    category: "admin",
    legacyPushCategory: "ACCOUNT",
    channels: ["P"],
    priority: "normal",
    requiredFlags: ["DINAR_PUSH_ADMIN"],
    ownerOnly: true,
    title: () => "تقرير اليوم جاهز",
    body: () => "اكتب لجاسم «صحة النظام» لتقرأه",
    link: () => adminSurfaceLink(),
  },
  "admin.report_new": {
    category: "admin",
    legacyPushCategory: "ACCOUNT",
    channels: ["C"],
    priority: "digest",
    requiredFlags: ["DINAR_PUSH_ADMIN"],
    ownerOnly: true,
    title: () => "بلاغات جديدة",
    body: () => "إعلانات مبلّغ عنها بانتظار المراجعة",
    link: () => adminSurfaceLink(),
  },
  // Reports, disputes and passenger transport: the only things a person still decides (DINAR_AUTO_REVIEW).
  "admin.waiting": {
    category: "admin",
    legacyPushCategory: "ACCOUNT",
    channels: ["P"],
    priority: "normal",
    requiredFlags: ["DINAR_PUSH_ADMIN"],
    ownerOnly: true,
    title: () => "أمر ينتظر قرارك",
    body: () => "اكتب لجاسم «ما ينتظرني» لتراه وتقرر",
    link: () => adminSurfaceLink(),
  },
};

export const NOTIFY_EVENT_KEYS = Object.keys(NOTIFY_CATALOG) as NotifyEventKey[];

export type RenderedNotification = {
  event: NotifyEventKey;
  category: NotifyCategory;
  legacyPushCategory: PushCategory;
  channels: readonly NotifyChannel[];
  priority: NotifyPriority;
  title: string;
  body: string;
  link: string;
  tag?: string;
  entityId?: string;
};

export function renderNotification(event: NotifyEventKey, data: NotifyEventData = {}): RenderedNotification {
  const spec = NOTIFY_CATALOG[event];
  if (!spec) throw new Error(`Unknown notification event: ${String(event)}`);
  const entityId = spec.entityField && typeof data[spec.entityField] === "string"
    ? data[spec.entityField]!.toLowerCase()
    : undefined;
  return {
    event,
    category: spec.category,
    legacyPushCategory: spec.legacyPushCategory,
    channels: spec.channels,
    priority: spec.priority,
    title: clip(spec.title(data), TITLE_MAX),
    body: clip(spec.body(data), BODY_MAX),
    link: safeDeepLink(spec.link(data)),
    tag: spec.tag?.(data),
    entityId,
  };
}
