/**
 * Jassim Ads — the review state decides what is served (owner decision 2026-12-13).
 *
 * Pure and offline: it reads the stored state, not a database. It proves that only APPROVED opens
 * serving, that a missing record changes nothing, and that the reviewer rules in `moderation.ts`
 * still refuse a self review and an unknown reason.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewGatesServing, reviewStateLabel } from "../src/lib/ads/review-gate.ts";
import { applyAdReviewEvent, emptyAdReview, mayServe } from "../src/lib/ads/moderation.ts";

const creative = { title: "كرسي خشبي مستعمل بحالة جيدة", destinationUrl: "https://jassimai.com/listings/x", imageUrl: "https://jassimai.com/img/x.jpg", placement: "HERO" };

test("REV-01: a listing with no review record keeps serving", () => {
  assert.equal(reviewGatesServing(null).block, false);
  assert.equal(reviewGatesServing(undefined).block, false);
});

test("REV-02: a submitted, in-review or rejected listing is not served", () => {
  for (const state of ["SUBMITTED", "IN_REVIEW", "CHANGES_REQUESTED", "REJECTED"]) {
    const gate = reviewGatesServing({ state });
    assert.equal(gate.block, true, state);
    assert.ok(gate.reason, state);
  }
});

test("REV-03: only an approved listing is served", () => {
  assert.equal(reviewGatesServing({ state: "APPROVED" }).block, false);
  assert.equal(reviewStateLabel("APPROVED"), "الإعلان معتمد");
});

test("REV-04: an unknown stored state is treated as submitted, never as approved", () => {
  const gate = reviewGatesServing({ state: "SOMETHING_ELSE" });
  assert.equal(gate.block, true);
  assert.equal(gate.state, "SUBMITTED");
});

test("REV-05: the advertiser submits, a reviewer approves, and only then may it serve", () => {
  const submitted = applyAdReviewEvent(emptyAdReview("L1"), { type: "SUBMIT", actorId: "seller", actorRole: "ADVERTISER", creative });
  assert.equal(submitted.status, "APPLIED");
  if (submitted.status !== "APPLIED") return;
  assert.equal(mayServe(submitted.review), false);
  const started = applyAdReviewEvent(submitted.review, { type: "START_REVIEW", actorId: "admin", actorRole: "REVIEWER" });
  assert.equal(started.status, "APPLIED");
  if (started.status !== "APPLIED") return;
  const approved = applyAdReviewEvent(started.review, { type: "APPROVE", actorId: "admin", actorRole: "REVIEWER" });
  assert.equal(approved.status, "APPLIED");
  if (approved.status !== "APPLIED") return;
  assert.equal(mayServe(approved.review), true);
});

test("REV-06: no one reviews their own ad, and a rejection needs a known reason", () => {
  const submitted = applyAdReviewEvent(emptyAdReview("L2"), { type: "SUBMIT", actorId: "seller", actorRole: "ADVERTISER", creative });
  if (submitted.status !== "APPLIED") return assert.fail("submit refused");
  const started = applyAdReviewEvent(submitted.review, { type: "START_REVIEW", actorId: "admin", actorRole: "REVIEWER" });
  if (started.status !== "APPLIED") return assert.fail("review refused");
  const self = applyAdReviewEvent(started.review, { type: "APPROVE", actorId: "seller", actorRole: "REVIEWER" });
  assert.equal(self.status, "REJECTED");
  const unknownReason = applyAdReviewEvent(started.review, { type: "REJECT", actorId: "admin", actorRole: "REVIEWER", reason: "BECAUSE" });
  assert.equal(unknownReason.status, "REJECTED");
});
