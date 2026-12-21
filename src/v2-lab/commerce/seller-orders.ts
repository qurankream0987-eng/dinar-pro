/**
 * Module 2 — Seller Orders Card Engine.
 * - Speech trigger: "جاسم ما الطلبات التي وصلتني؟"
 * - Statuses: NEW / AWAITING_REPLY / AGREED / CLOSED
 * - Quick actions: REPLY, CONFIRM, DECLINE
 * - Speech follow-up filters: "طلبات اليوم فقط", "الجديدة فقط", "المعلقة/تنتظر ردي", etc.
 */
import { normalizeArabicCommerce } from "./normalize.ts";
import type {
  SellerOrder,
  SellerOrderAction,
  SellerOrdersFilter,
  SellerOrdersSummary,
  SellerOrderStatus,
} from "./types.ts";

const SELLER_ORDERS_QUERY_RE =
  /(?:^|\s)(?:ما|شو|وش|شنو|اعرض|ورني|وريني|راويني|جيب)\s+(?:ال)?طلبات(?:\s+(?:التي|اللي)\s+(?:وصلتني|عندي|جديده|وصلت))?(?:\s|$)/u;

export function isSellerOrdersQuery(message: string): boolean {
  const norm = normalizeArabicCommerce(message);
  if (SELLER_ORDERS_QUERY_RE.test(norm)) return true;
  if (/(?:طلبات|الطلبات)/u.test(norm) && /(?:وصلتني|المستلمه|اليوم|الجديده)/u.test(norm)) return true;
  return false;
}

export function parseSellerOrdersFollowup(message: string, nowMs: number): SellerOrdersFilter | null {
  const norm = normalizeArabicCommerce(message);
  if (!norm) return null;

  const todayOnly = /(?:^|\s)(?:اليوم|النهارده|هاليوم)(?:\s+فقط|\s+بس)?(?:\s|$)/u.test(norm);

  let status: SellerOrderStatus | undefined;
  if (/(?:جديد|جديده|الجديده)/u.test(norm)) status = "NEW";
  else if (/(?:تنتظر\s+ردي|بانتظار\s+الرد|معلق|معلقه|منتظر)/u.test(norm)) status = "AWAITING_REPLY";
  else if (/(?:متفق|المتفق|مؤكد|مؤكده|المؤكده|موافق)/u.test(norm)) status = "AGREED";
  else if (/(?:مغلق|مغلقه|المغلقه|منتهي|منتهيه|مرفوض|مرفوضه)/u.test(norm)) status = "CLOSED";

  if (!todayOnly && !status) return null;
  return {
    ...(status ? { status } : {}),
    ...(todayOnly ? { todayOnly: true, nowMs } : {}),
  };
}

function isSameUtcDay(aMs: number, bMs: number): boolean {
  const a = new Date(aMs);
  const b = new Date(bMs);
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate()
  );
}

export function summarizeSellerOrders(
  orders: SellerOrder[],
  filter: SellerOrdersFilter = {},
): SellerOrdersSummary {
  const counts: Record<SellerOrderStatus, number> = {
    NEW: 0,
    AWAITING_REPLY: 0,
    AGREED: 0,
    CLOSED: 0,
  };

  for (const order of orders) {
    counts[order.status] += 1;
  }

  const nowMs = filter.nowMs ?? Date.now();
  const filtered = orders
    .filter((order) => {
      if (filter.status && order.status !== filter.status) return false;
      if (filter.todayOnly && !isSameUtcDay(order.createdAt, nowMs)) return false;
      return true;
    })
    .sort((a, b) => b.createdAt - a.createdAt);

  return {
    total: orders.length,
    counts,
    orders: filtered,
    appliedFilter: filter,
  };
}

export function applySellerOrderAction(
  order: SellerOrder,
  action: SellerOrderAction,
  nowMs: number,
  note?: string,
): SellerOrder {
  if (order.status === "CLOSED") return order;

  const nextStatus: SellerOrderStatus =
    action === "CONFIRM"
      ? "AGREED"
      : action === "DECLINE"
        ? "CLOSED"
        : "AWAITING_REPLY";

  return {
    ...order,
    status: nextStatus,
    updatedAt: nowMs,
    ...(note !== undefined ? { lastSellerNote: note } : {}),
  };
}

export function getSellerOrderStatusLabelAr(status: SellerOrderStatus): string {
  switch (status) {
    case "NEW":
      return "جديد";
    case "AWAITING_REPLY":
      return "بانتظار رد";
    case "AGREED":
      return "تم الاتفاق";
    case "CLOSED":
      return "مغلق";
  }
}
