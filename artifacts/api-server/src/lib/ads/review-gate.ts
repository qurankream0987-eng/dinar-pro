/**
 * Jassim Ads — who may serve while a review is open.
 *
 * The rule is small and pure: a promoted listing whose creative has a review record serves only
 * from APPROVED. A listing with no record keeps the behaviour it had before reviews existed, so the
 * legacy paid plans are not stopped by a rule they never met. Nothing here cancels a campaign or
 * touches money: the reviewer's decision changes what is shown, not what was paid.
 */
import type { AdReviewState } from "./moderation.ts";

export type ReviewGate = { block: boolean; state: AdReviewState | null; reason?: string };

const LABELS: Record<string, string> = {
  SUBMITTED: "الإعلان بانتظار المراجعة",
  IN_REVIEW: "الإعلان قيد المراجعة",
  CHANGES_REQUESTED: "الإعلان يحتاج تعديلًا قبل الظهور",
  REJECTED: "الإعلان مرفوض",
  APPROVED: "الإعلان معتمد",
};

/** Whether a stored review record stops this listing from being served. */
export function reviewGatesServing(row: { state: string } | null | undefined): ReviewGate {
  if (!row) return { block: false, state: null };
  if (row.state === "APPROVED") return { block: false, state: "APPROVED" };
  const state = (LABELS[row.state] ? row.state : "SUBMITTED") as AdReviewState;
  return { block: true, state, reason: LABELS[state] };
}

/** The state a decision is allowed to move to, for the admin route's own answer. */
export function reviewStateLabel(state: string): string {
  return LABELS[state] ?? "حالة غير معروفة";
}
