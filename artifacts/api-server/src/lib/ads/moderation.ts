/**
 * Jassim Ads — creative moderation state machine (AD-06).
 *
 * Pure and deterministic: no database, no network, no payment, no model. The campaign engine
 * stores the returned record; every decision needs a reviewer role, and no person may review
 * their own submission.
 *
 * Allowed creative rules come from `validateAdCreative`: a creative that fails validation is
 * refused at submission, so it never reaches a reviewer queue. Approval is about policy and
 * quality, and the policy itself belongs to the owner: this module only requires a typed reason
 * code, and a note when the code is OTHER. It invents no prohibition and no price.
 */

import {
  validateAdCreative,
  type AdCreativeInput,
  type CreativeIssue,
  type CreativeValidationOptions,
} from "./creative-validation.ts";

export type AdReviewState = "SUBMITTED" | "IN_REVIEW" | "CHANGES_REQUESTED" | "APPROVED" | "REJECTED";

export const AD_REVIEW_REASONS = [
  "PROHIBITED_CLAIM",
  "MISLEADING",
  "DESTINATION_MISMATCH",
  "IMAGE_QUALITY",
  "POLICY_OTHER",
] as const;

export type AdReviewReason = (typeof AD_REVIEW_REASONS)[number];

export type AdReviewEvent =
  | {
      type: "SUBMIT";
      actorId: string;
      actorRole: string;
      creative: AdCreativeInput;
      options?: CreativeValidationOptions;
    }
  | { type: "START_REVIEW"; actorId: string; actorRole: string }
  | { type: "APPROVE"; actorId: string; actorRole: string }
  | { type: "REQUEST_CHANGES"; actorId: string; actorRole: string; reason: string; note?: string }
  | { type: "REJECT"; actorId: string; actorRole: string; reason: string; note?: string };

export type AdReviewDecision = {
  state: AdReviewState;
  actorId: string;
  reason: string | null;
  note: string | null;
  atSeq: number;
};

export type AdReviewRecord = {
  campaignId: string;
  state: AdReviewState;
  seq: number;
  submittedBy: string | null;
  creative: { title: string; body: string; destinationUrl: string; imageUrl: string | null } | null;
  decisions: AdReviewDecision[];
};

export type AdReviewOutcome =
  | { status: "APPLIED"; review: AdReviewRecord }
  | {
      status: "REJECTED";
      code:
        | "ROLE_NOT_ALLOWED"
        | "STAGE_NOT_ALLOWED"
        | "CREATIVE_INVALID"
        | "REASON_REQUIRED"
        | "NOTE_REQUIRED"
        | "SELF_REVIEW_NOT_ALLOWED";
      message: string;
      issues?: CreativeIssue[];
    };

export function emptyAdReview(campaignId: string): AdReviewRecord {
  return { campaignId, state: "SUBMITTED", seq: 0, submittedBy: null, creative: null, decisions: [] };
}

const refuse = (
  code: Extract<AdReviewOutcome, { status: "REJECTED" }>["code"],
  message: string,
  issues?: CreativeIssue[],
): AdReviewOutcome => ({ status: "REJECTED", code, message, ...(issues ? { issues } : {}) });

const decide = (
  review: AdReviewRecord,
  state: AdReviewState,
  actorId: string,
  reason: string | null,
  note: string | null,
): AdReviewOutcome => {
  const next: AdReviewRecord = {
    ...review,
    state,
    seq: review.seq + 1,
    decisions: [...review.decisions, { state, actorId, reason, note, atSeq: review.seq + 1 }],
  };
  return { status: "APPLIED", review: next };
};

/**
 * Applies one review event. A refused event returns the record unchanged, so nothing is stored
 * and the reviewer reads the reason.
 */
export function applyAdReviewEvent(review: AdReviewRecord, event: AdReviewEvent): AdReviewOutcome {
  if (event.type === "SUBMIT") {
    if (event.actorRole !== "ADVERTISER") return refuse("ROLE_NOT_ALLOWED", "التقديم من المعلن.");
    if (review.state === "IN_REVIEW" || review.state === "APPROVED")
      return refuse("STAGE_NOT_ALLOWED", "لا يمكن التقديم في هذه الحالة.");
    const result = validateAdCreative(event.creative, event.options);
    if (!result.ok) return refuse("CREATIVE_INVALID", "التصميم لا يمرّ قواعد المحتوى بعد.", result.issues);
    const next: AdReviewRecord = {
      ...review,
      state: "SUBMITTED",
      seq: review.seq + 1,
      submittedBy: event.actorId,
      creative: result.normalized,
      decisions: [
        ...review.decisions,
        { state: "SUBMITTED", actorId: event.actorId, reason: null, note: null, atSeq: review.seq + 1 },
      ],
    };
    return { status: "APPLIED", review: next };
  }

  if (event.actorRole !== "REVIEWER") return refuse("ROLE_NOT_ALLOWED", "القرار من المراجع.");
  if (review.submittedBy && review.submittedBy === event.actorId)
    return refuse("SELF_REVIEW_NOT_ALLOWED", "لا يراجع المرء إعلانه.");
  if (!review.submittedBy || !review.creative) return refuse("STAGE_NOT_ALLOWED", "لا يوجد إعلان مقدم.");

  if (event.type === "START_REVIEW") {
    if (review.state !== "SUBMITTED") return refuse("STAGE_NOT_ALLOWED", "المراجعة تبدأ بعد التقديم.");
    return decide(review, "IN_REVIEW", event.actorId, null, null);
  }

  if (review.state !== "IN_REVIEW") return refuse("STAGE_NOT_ALLOWED", "القرار بعد بدء المراجعة فقط.");

  if (event.type === "APPROVE") return decide(review, "APPROVED", event.actorId, null, null);

  const reason = event.reason.trim();
  if (!reason || !(AD_REVIEW_REASONS as readonly string[]).includes(reason))
    return refuse("REASON_REQUIRED", "سبب القرار مطلوب من القائمة.");
  const note = event.note?.trim() ?? "";
  if (reason === "POLICY_OTHER" && !note)
    return refuse("NOTE_REQUIRED", "السبب «سياسة أخرى» يحتاج ملاحظة.");
  return decide(
    review,
    event.type === "REJECT" ? "REJECTED" : "CHANGES_REQUESTED",
    event.actorId,
    reason,
    note || null,
  );
}

/** A campaign may serve only from an approved review. Nothing else opens serving. */
export function mayServe(review: AdReviewRecord): boolean {
  return review.state === "APPROVED";
}
