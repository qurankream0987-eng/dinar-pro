import type { DealCard } from "./DealCardPanel";

export type DealStageStep = {
  id: string;
  label: string;
  state: "DONE" | "CURRENT" | "PENDING";
};

/**
 * Pure presentation helper deriving the 4-stage visual timeline strictly from the
 * server-authored `DealCard` snapshot. Never invents or mutates deal state.
 */
export function deriveDealStages(card: DealCard, dir: "rtl" | "ltr" = "rtl"): DealStageStep[] {
  const isLtr = dir === "ltr";
  const status = card.status;
  const bothApproved = Boolean(card.agreedMethod && card.approvals.seller && card.approvals.buyer);
  const executionConfirmed = ["SELLER_CONFIRMED_RECEIPT", "COD_COLLECTED", "COMPLETED"].includes(status);
  const awaitingExecution = ["AWAITING_PAYMENT", "COD_PENDING_DELIVERY", "BUYER_REPORTED_PAID"].includes(status);
  const isCompleted = status === "COMPLETED";
  const isClosedNegative = status === "CANCELLED" || status === "DISPUTED";

  if (isClosedNegative) {
    return [
      { id: "offer", label: isLtr ? "Order created" : "إنشاء الطلب", state: "DONE" },
      { id: "agreement", label: isLtr ? "Method agreement" : "الاتفاق على الطريقة", state: bothApproved ? "DONE" : "PENDING" },
      {
        id: "outcome",
        label:
          status === "CANCELLED"
            ? isLtr ? "Deal cancelled" : "تم إلغاء الصفقة"
            : isLtr ? "Under dispute review" : "قيد مراجعة النزاع",
        state: "CURRENT",
      },
    ];
  }

  return [
    { id: "offer", label: isLtr ? "Order created" : "إنشاء الطلب", state: "DONE" },
    {
      id: "agreement",
      label: isLtr ? "Method & approvals" : "الاتفاق وموافقة الطرفين",
      state: bothApproved ? "DONE" : "CURRENT",
    },
    {
      id: "execution",
      label: isLtr ? "Payment / Handover" : "التنفيذ والتسليم",
      state: executionConfirmed ? "DONE" : bothApproved || awaitingExecution ? "CURRENT" : "PENDING",
    },
    {
      id: "completed",
      label: isLtr ? "Completed" : "اكتمال الصفقة",
      state: isCompleted ? "DONE" : executionConfirmed ? "CURRENT" : "PENDING",
    },
  ];
}
