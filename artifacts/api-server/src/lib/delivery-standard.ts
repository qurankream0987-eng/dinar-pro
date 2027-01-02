/**
 * Jassim's one delivery standard (delivery phase 1, owner's word 2026-12-31). Pure: no database, no network.
 *
 * Every carrier speaks its own words: a company's system, a company without one through its link, an
 * independent driver, and the older fulfilment model each keep their own statuses. This file turns each of
 * them into ONE vocabulary that the order card, the tracking card and the notifications read, so one order
 * never shows two different states. Nothing here invents a state: a word we do not know changes nothing.
 *
 *   REQUESTED → ACCEPTED → PICKED_UP → IN_TRANSIT → DELIVERED
 *   ends: DECLINED, EXPIRED, CANCELLED, FAILED (with a reason)
 *
 * The order_deliveries row stays the authority for whether a delivery is open (its own, coarser words);
 * the standard is what happened. Jassim is the go-between, never the carrier, and holds no money.
 */

export const DELIVERY_STATUSES = ["REQUESTED", "ACCEPTED", "PICKED_UP", "IN_TRANSIT", "DELIVERED", "DECLINED", "EXPIRED", "CANCELLED", "FAILED"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const DELIVERY_SOURCES = ["REQUEST", "CARRIER_API", "CARRIER_WEBHOOK", "CARRIER_LINK", "DRIVER", "BUYER_CODE", "PARTY", "SYSTEM"] as const;
export type DeliverySource = (typeof DELIVERY_SOURCES)[number];

export const FAILURE_REASONS = ["BUYER_UNAVAILABLE", "ADDRESS_UNREACHABLE", "ITEM_ISSUE", "CARRIER_UNABLE", "OTHER"] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

/** The forward path; the ends close it. */
export const DELIVERY_PATH: readonly DeliveryStatus[] = ["REQUESTED", "ACCEPTED", "PICKED_UP", "IN_TRANSIT", "DELIVERED"];
const ENDS: readonly DeliveryStatus[] = ["DELIVERED", "DECLINED", "EXPIRED", "CANCELLED", "FAILED"];

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  REQUESTED: "بانتظار رد الناقل",
  ACCEPTED: "قبل الناقل الطلب",
  PICKED_UP: "استلم الناقل الغرض",
  IN_TRANSIT: "في الطريق",
  DELIVERED: "تم التسليم",
  DECLINED: "اعتذر الناقل",
  EXPIRED: "لم يرد الناقل في الوقت",
  CANCELLED: "أُلغي التوصيل",
  FAILED: "تعذّر التسليم",
};
export const FAILURE_REASON_LABELS: Record<FailureReason, string> = {
  BUYER_UNAVAILABLE: "لم يرد المستلم",
  ADDRESS_UNREACHABLE: "تعذّر الوصول إلى العنوان",
  ITEM_ISSUE: "مشكلة في الغرض",
  CARRIER_UNABLE: "الناقل لم يستطع التنفيذ",
  OTHER: "سبب آخر",
};
export const DELIVERY_SOURCE_LABELS: Record<DeliverySource, string> = {
  REQUEST: "طلب التوصيل في جاسم",
  CARRIER_API: "نظام الناقل",
  CARRIER_WEBHOOK: "إشعار من نظام الناقل",
  CARRIER_LINK: "رابط الناقل",
  DRIVER: "السائق",
  BUYER_CODE: "رمز التسليم من المشتري",
  PARTY: "صاحب الطلب",
  SYSTEM: "جاسم",
};

export const isDeliveryStatus = (value: unknown): value is DeliveryStatus => (DELIVERY_STATUSES as readonly unknown[]).includes(value);
export const isEnd = (status: DeliveryStatus) => ENDS.includes(status);

/**
 * Whether a delivery at `from` may move to `to`: forward only along the path, an end is final, and an end
 * other than DELIVERED is reachable from any open state. The same status again is not a move.
 */
export function canAdvance(from: DeliveryStatus, to: DeliveryStatus): boolean {
  if (from === to || isEnd(from)) return false;
  if (to === "DELIVERED") return from !== "REQUESTED";
  if (isEnd(to)) return to === "DECLINED" || to === "EXPIRED" ? from === "REQUESTED" : true;
  return DELIVERY_PATH.indexOf(to) > DELIVERY_PATH.indexOf(from);
}

// ─── Each existing vocabulary, read as the standard ──────────────────────────────────────────────────

/** order_deliveries (0135). Its ON_THE_WAY covers both picked up and on the road: the road is the safe read. */
export function fromOrderDelivery(status: string): DeliveryStatus | null {
  return ({ REQUESTED: "REQUESTED", ACCEPTED: "ACCEPTED", ON_THE_WAY: "IN_TRANSIT", DELIVERED: "DELIVERED", DECLINED: "DECLINED", EXPIRED: "EXPIRED", CANCELLED: "CANCELLED" } as Record<string, DeliveryStatus>)[status] ?? null;
}
/** connect_manual_requests (0121): a company without a system, through its link. */
export function fromManualRequest(status: string): DeliveryStatus | null {
  return ({ SENT: "REQUESTED", ACCEPTED: "ACCEPTED", PREPARING: "ACCEPTED", READY: "ACCEPTED", OUT_FOR_DELIVERY: "IN_TRANSIT", DELIVERED: "DELIVERED", DECLINED: "DECLINED", CANCELLED: "CANCELLED" } as Record<string, DeliveryStatus>)[status] ?? null;
}
/** order_fulfillments (0020), the older model. */
export function fromFulfillment(status: string): DeliveryStatus | null {
  return ({ REQUESTED: "REQUESTED", ACCEPTED: "ACCEPTED", READY_FOR_PICKUP: "ACCEPTED", PICKED_UP: "PICKED_UP", OUT_FOR_DELIVERY: "IN_TRANSIT", DELIVERED: "DELIVERED", CANCELLED: "CANCELLED", FAILED: "FAILED" } as Record<string, DeliveryStatus>)[status] ?? null;
}
/** delivery_progress_events (0032), the older driver steps. */
export function fromProgressEvent(type: string): DeliveryStatus | null {
  return ({ PICKED_UP: "PICKED_UP", OUT_FOR_DELIVERY: "IN_TRANSIT", ARRIVED: "IN_TRANSIT", HANDED_OFF: "DELIVERED", BUYER_RECEIVED: "DELIVERED" } as Record<string, DeliveryStatus>)[type] ?? null;
}

/**
 * A company's own status word, as the standard. Unlike the older reading it keeps picked up apart from on
 * the road, and it reads a failure as FAILED instead of ignoring it. Anything unknown is null: no change.
 */
export function carrierWordOf(raw: unknown): DeliveryStatus | null {
  const text = String(raw ?? "").toLowerCase().trim().replace(/[\s-]+/g, "_").slice(0, 60);
  if (!text) return null;
  if (/fail|undeliver|not_deliver|^(?:returned|return_to|rto)|تعذر|فشل/u.test(text)) return "FAILED";
  if (/cancel|ملغ|أُلغي|ألغي/u.test(text)) return "CANCELLED";
  if (/reject|declin|refus|اعتذر|رفض/u.test(text)) return "DECLINED";
  if (/^(?:delivered|completed|done)$|^(?:تم_التسليم|سُ?لّ?م|تم_التوصيل)$/u.test(text)) return "DELIVERED";
  if (/out_for|on_the_way|in_transit|transit|en_route|shipped|dispatched|في_الطريق|خرج/u.test(text)) return "IN_TRANSIT";
  if (/picked|collected|pickup_done|استلم|تم_الاستلام/u.test(text)) return "PICKED_UP";
  if (/accept|confirm|assigned|scheduled|قبل|مؤكد/u.test(text)) return "ACCEPTED";
  if (/^(?:created|pending|new|requested)$/.test(text)) return "REQUESTED";
  return null;
}

/** A company's failure word, when it gave one; anything unknown is OTHER. */
export function failureReasonOf(raw: unknown): FailureReason {
  const text = String(raw ?? "").toLowerCase().trim().replace(/[\s-]+/g, "_").slice(0, 120);
  if (/no_?answer|unreachable_customer|customer_not|buyer|recipient|لم_?يرد|المستلم/u.test(text)) return "BUYER_UNAVAILABLE";
  if (/address|location|عنوان/u.test(text)) return "ADDRESS_UNREACHABLE";
  if (/damag|item|package|parcel|غرض|تالف/u.test(text)) return "ITEM_ISSUE";
  if (/vehicle|driver|capacity|carrier|سائق/u.test(text)) return "CARRIER_UNABLE";
  return "OTHER";
}

/**
 * The order_deliveries word for a standard status, for the row's own lifecycle: PICKED_UP and IN_TRANSIT are
 * its ON_THE_WAY, and a failure closes the row (CANCELLED) so another carrier can be asked; the log keeps FAILED.
 */
export function rowStatusOf(status: DeliveryStatus): string {
  return ({ REQUESTED: "REQUESTED", ACCEPTED: "ACCEPTED", PICKED_UP: "ON_THE_WAY", IN_TRANSIT: "ON_THE_WAY", DELIVERED: "DELIVERED", DECLINED: "DECLINED", EXPIRED: "EXPIRED", CANCELLED: "CANCELLED", FAILED: "CANCELLED" } as const)[status];
}

export type DeliveryEventView = { status: DeliveryStatus; source: DeliverySource; at: string; providerStatus: string | null; reason: FailureReason | null };

/**
 * Pure: the one status an order shows, from the row's own word and the log. The log is read in order and
 * only forward moves count, so a late or repeated word never moves a delivery back.
 */
export function standardStatusOf(rowStatus: string, events: readonly Pick<DeliveryEventView, "status">[]): DeliveryStatus {
  let current: DeliveryStatus = "REQUESTED";
  for (const event of events) if (canAdvance(current, event.status)) current = event.status;
  const row = fromOrderDelivery(rowStatus);
  // The row may be ahead of the log (a step taken before the standard was on): the row's word then wins,
  // except that a logged PICKED_UP is not undone by the row's coarser ON_THE_WAY.
  if (row && !(rowStatus === "ON_THE_WAY" && current === "PICKED_UP") && canAdvance(current, row)) current = row;
  return current;
}

/** The steps a tracking card draws, each done, current or still ahead. A closed end shows on its own. */
export function trackingSteps(status: DeliveryStatus): { status: DeliveryStatus; label: string; state: "done" | "current" | "ahead" }[] {
  const at = DELIVERY_PATH.indexOf(status);
  return DELIVERY_PATH.map((step, index) => ({ status: step, label: DELIVERY_STATUS_LABELS[step], state: at < 0 ? (index === 0 ? "done" : "ahead") : index < at ? "done" : index === at ? (status === "DELIVERED" ? "done" : "current") : "ahead" }));
}

/** On by the owner's word only; off in every deployment until then. */
export const deliveryStandardOn = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_DELIVERY_STANDARD?.trim().toLowerCase() === "true";
