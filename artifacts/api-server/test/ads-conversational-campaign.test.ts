/**
 * Jassim Ads — the conversational draft and quote, without a database.
 *
 * The catalog rows below are fixtures shaped like `promotion_products`. They carry the owner-approved
 * HERO cells (3/8, 7/15, 14/27) and top-bar cells (3/3, 7/6, 14/10, 30/18) only so the arithmetic and
 * the refusals can be checked; no price is hard-coded in the module under test.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AD_SLOTS,
  applyDraftChoice,
  campaignAuditEvents,
  campaignHasActivePlacement,
  campaignPreparationAfterQuote,
  campaignRequestFingerprint,
  CAMPAIGN_PREPARATION_STATES,
  emptyCampaignDraft,
  isCampaignServable,
  quoteCampaignDraft,
  SLOT_CATALOG_PLACEMENT,
  STORED_CAMPAIGN_STATUSES,
  type CatalogRow,
  type CampaignDraft,
  type WalletSnapshot,
} from "../src/lib/ads/conversational-campaign.ts";
import { storePlacementMayServe, subjectMayUsePlacement } from "../src/lib/ads/placement-policy.ts";

const HERO: CatalogRow = {
  productId: "prod-hero",
  placement: "HERO",
  subjectKinds: ["LISTING", "STORE"],
  pricingUnit: "DAY",
  priceMinor: 0,
  durationDays: 7,
  minDays: 3,
  maxDays: 14,
  currencyCode: "JOD",
  available: true,
};

/** The owner-approved HERO price list, as catalog rows: 3/8, 7/15, 14/27. */
const HERO_PRICED: CatalogRow = { ...HERO, pricingUnit: "PERIOD", priceMinor: 1500, durationDays: 7 };

const SIDEBAR: CatalogRow = {
  productId: "prod-sidebar",
  placement: "SIDEBAR",
  subjectKinds: ["STORE"],
  pricingUnit: "PERIOD",
  priceMinor: 600,
  durationDays: 7,
  currencyCode: "JOD",
  available: true,
};

/** The owner-approved top-bar price list, listing-only: 3/3, 7/6, 14/10, 30/18. */
const TOP_BAR_PRICED: CatalogRow = {
  ...HERO,
  productId: "prod-top-bar",
  placement: "TOP_BAR",
  subjectKinds: ["LISTING"],
  pricingUnit: "PERIOD",
  priceMinor: 600,
  durationDays: 7,
};

const CATALOG: CatalogRow[] = [HERO_PRICED, SIDEBAR];

const WALLET_OK: WalletSnapshot = { status: "AVAILABLE", availableMinor: 2000, heldMinor: 0, currencyCode: "JOD" };

function draftWith(changes: Partial<CampaignDraft>): CampaignDraft {
  return { ...emptyCampaignDraft("draft-1"), campaignType: "STORE", subjectId: "store-1", slot: "SIDEBAR", days: 7, ...changes };
}

test("ADS-CQ-01: a store campaign on the sidebar is priced by the server catalog", () => {
  const quote = quoteCampaignDraft({ draft: draftWith({}), catalog: CATALOG, wallet: WALLET_OK });
  assert.equal(quote.status, "QUOTED");
  if (quote.status !== "QUOTED") return;
  assert.equal(quote.totalMinor, 600);
  assert.equal(quote.lines[0]?.placement, "SIDEBAR");
  assert.equal(quote.lines[0]?.priceMinor, 600);
  assert.equal(quote.ready, true);
});

test("ADS-CQ-02: changing the placement keeps the duration and re-prices the campaign", () => {
  const first = quoteCampaignDraft({ draft: draftWith({}), catalog: CATALOG, wallet: WALLET_OK });
  const moved = applyDraftChoice(draftWith({}), { kind: "SLOT", slot: "MAIN" }).draft;
  assert.equal(moved.days, 7, "the duration the seller chose stays");
  assert.equal(moved.campaignType, "STORE");
  assert.equal(moved.subjectId, "store-1");
  const second = quoteCampaignDraft({ draft: moved, catalog: CATALOG, wallet: WALLET_OK });
  assert.equal(second.status, "QUOTED");
  if (second.status !== "QUOTED" || first.status !== "QUOTED") return;
  assert.equal(second.totalMinor, 1500);
  assert.notEqual(second.totalMinor, first.totalMinor);
});

test("ADS-CQ-03: changing the duration re-prices from the catalog, not from the old quote", () => {
  // A per-day product: the same slot at 7 and at 14 days must not return the earlier amount.
  const perDay: CatalogRow[] = [
    { ...HERO, pricingUnit: "DAY", priceMinor: 500, minDays: 3, maxDays: 30 },
  ];
  const product = (days: number) => draftWith({ campaignType: "PRODUCT", subjectId: "listing-1", slot: "MAIN", days });
  const seven = quoteCampaignDraft({ draft: product(7), catalog: perDay, wallet: WALLET_OK });
  const fourteen = quoteCampaignDraft({ draft: product(14), catalog: perDay, wallet: WALLET_OK });
  assert.equal(seven.status, "QUOTED");
  assert.equal(fourteen.status, "QUOTED");
  if (seven.status !== "QUOTED" || fourteen.status !== "QUOTED") return;
  assert.equal(seven.totalMinor, 3500);
  assert.equal(fourteen.totalMinor, 7000);

  // A per-period product accepts only its own duration: 14 days on the SIDEBAR period is refused.
  const period = quoteCampaignDraft({ draft: draftWith({ days: 14 }), catalog: CATALOG, wallet: WALLET_OK });
  assert.equal(period.status, "NOT_QUOTABLE");
  if (period.status === "NOT_QUOTABLE") assert.equal(period.code, "DURATION_NOT_PRICED");
});

test("ADS-CQ-04: an incomplete draft asks only for what is missing", () => {
  const quote = quoteCampaignDraft({
    draft: emptyCampaignDraft("draft-2"),
    catalog: CATALOG,
    wallet: WALLET_OK,
  });
  assert.equal(quote.status, "NOT_QUOTABLE");
  if (quote.status !== "NOT_QUOTABLE") return;
  assert.equal(quote.code, "CAMPAIGN_INCOMPLETE");
  assert.deepEqual(quote.missing, ["campaignType", "subjectId", "slot", "days"]);
});

test("ADS-CQ-05: a slot with no serving product is reported, never priced by guess", () => {
  // BELOW_ANSWER has no catalog placement; TOP_BAR is now a sold listing slot (owner-approved rows).
  assert.equal(SLOT_CATALOG_PLACEMENT.BELOW_ANSWER, null);
  assert.equal(SLOT_CATALOG_PLACEMENT.TOP_BAR, "TOP_BAR");
  const quote = quoteCampaignDraft({
    draft: draftWith({ campaignType: "MULTI_PRODUCT", slot: "BELOW_ANSWER", productIds: ["p1"] }),
    catalog: CATALOG,
    wallet: WALLET_OK,
  });
  assert.equal(quote.status, "NOT_QUOTABLE");
  if (quote.status !== "NOT_QUOTABLE") return;
  assert.equal(quote.code, "SLOT_NOT_CONFIGURED");
  assert.match(quote.message, /غير مهيأ/);
});

test("ADS-CQ-06: a placement the catalog does not hold is refused without an amount", () => {
  const quote = quoteCampaignDraft({
    draft: draftWith({ campaignType: "PRODUCT", subjectId: "listing-1", slot: "MAIN", days: 3 }),
    catalog: [SIDEBAR],
    wallet: WALLET_OK,
  });
  assert.equal(quote.status, "NOT_QUOTABLE");
  if (quote.status !== "NOT_QUOTABLE") return;
  assert.equal(quote.code, "PLACEMENT_NOT_SOLD");
});

test("ADS-CQ-07: an unavailable placement keeps its own server reason", () => {
  const quote = quoteCampaignDraft({
    draft: draftWith({}),
    catalog: [{ ...SIDEBAR, available: false, reason: "هذا الموضع ممتلئ حاليًا في سوقك" }],
    wallet: WALLET_OK,
  });
  assert.equal(quote.status, "NOT_QUOTABLE");
  if (quote.status !== "NOT_QUOTABLE") return;
  assert.equal(quote.code, "SUBJECT_NOT_ELIGIBLE");
  assert.equal(quote.message, "هذا الموضع ممتلئ حاليًا في سوقك");
});

test("ADS-CQ-08: a listing slot does not silently take a store campaign", () => {
  const quote = quoteCampaignDraft({
    draft: draftWith({ campaignType: "STORE", slot: "TOP_BAR", days: 7 }),
    catalog: [TOP_BAR_PRICED],
    wallet: WALLET_OK,
  });
  assert.equal(quote.status, "NOT_QUOTABLE");
  if (quote.status === "NOT_QUOTABLE") assert.equal(quote.code, "SUBJECT_NOT_ELIGIBLE");
});

test("ADS-CQ-09: a wallet that covers the campaign says by how much", () => {
  const quote = quoteCampaignDraft({ draft: draftWith({}), catalog: CATALOG, wallet: WALLET_OK });
  assert.equal(quote.status, "QUOTED");
  if (quote.status !== "QUOTED") return;
  assert.deepEqual(quote.budget, { status: "SUFFICIENT", availableMinor: 2000, totalMinor: 600, remainingMinor: 1400 });
  assert.equal(quote.ready, true);
});

test("ADS-CQ-10: a wallet that does not cover the campaign says what is missing", () => {
  const quote = quoteCampaignDraft({
    draft: draftWith({}),
    catalog: CATALOG,
    wallet: { status: "AVAILABLE", availableMinor: 250, heldMinor: 0, currencyCode: "JOD" },
  });
  assert.equal(quote.status, "QUOTED");
  if (quote.status !== "QUOTED") return;
  assert.deepEqual(quote.budget, { status: "INSUFFICIENT", availableMinor: 250, totalMinor: 600, shortfallMinor: 350 });
  assert.equal(quote.ready, false);
});

test("ADS-CQ-11: no wallet service means the card says so instead of a fake balance", () => {
  const quote = quoteCampaignDraft({
    draft: draftWith({}),
    catalog: CATALOG,
    wallet: { status: "UNAVAILABLE", reason: "خدمة المحفظة غير متاحة" },
  });
  assert.equal(quote.status, "QUOTED");
  if (quote.status !== "QUOTED") return;
  assert.deepEqual(quote.budget, { status: "WALLET_UNAVAILABLE", reason: "خدمة المحفظة غير متاحة" });
  assert.equal(quote.ready, false);
  assert.equal(campaignPreparationAfterQuote(quote, true), "AWAITING_PAYMENT_INTEGRATION");
});

test("ADS-CQ-12: a wallet in another currency refuses the quote", () => {
  const quote = quoteCampaignDraft({
    draft: draftWith({}),
    catalog: CATALOG,
    wallet: { status: "AVAILABLE", availableMinor: 100000, heldMinor: 0, currencyCode: "USD" },
  });
  assert.equal(quote.status, "NOT_QUOTABLE");
  if (quote.status === "NOT_QUOTABLE") assert.equal(quote.code, "PRICE_CURRENCY_MISMATCH");
});

test("ADS-CQ-13: an invalid choice leaves the previous draft untouched", () => {
  const draft = draftWith({});
  const bad = applyDraftChoice(draft, { kind: "DAYS", days: 0 });
  assert.equal(bad.rejection?.code, "CHOICE_INVALID");
  assert.deepEqual(bad.draft, draft);
  const badSlot = applyDraftChoice(draft, { kind: "SLOT", slot: "ROOFTOP" as never });
  assert.equal(badSlot.rejection?.code, "CHOICE_UNKNOWN");
  assert.deepEqual(badSlot.draft, draft);
});

test("ADS-CQ-14: every choice in a conversation is kept, in any order", () => {
  let draft = emptyCampaignDraft("draft-3");
  draft = applyDraftChoice(draft, { kind: "TYPE", campaignType: "STORE" }).draft;
  draft = applyDraftChoice(draft, { kind: "SLOT", slot: "SIDEBAR" }).draft;
  draft = applyDraftChoice(draft, { kind: "SUBJECT", subjectId: "store-9", subjectTitle: "متجر النور" }).draft;
  draft = applyDraftChoice(draft, { kind: "DAYS", days: 7 }).draft;
  assert.equal(draft.campaignType, "STORE");
  assert.equal(draft.slot, "SIDEBAR");
  assert.equal(draft.subjectId, "store-9");
  assert.equal(draft.subjectTitle, "متجر النور");
  assert.equal(draft.days, 7);
  // Moving the slot again keeps everything else.
  draft = applyDraftChoice(draft, { kind: "SLOT", slot: "MAIN" }).draft;
  assert.equal(draft.days, 7);
  assert.equal(draft.subjectId, "store-9");
  assert.equal(draft.seq, 5);
});

test("ADS-CQ-15: a repeated request has the same fingerprint, a changed one does not", () => {
  const draft = draftWith({});
  const repeat = applyDraftChoice(draft, { kind: "DAYS", days: 7 }).draft;
  assert.equal(campaignRequestFingerprint(draft), campaignRequestFingerprint(repeat));
  const changed = applyDraftChoice(draft, { kind: "DAYS", days: 14 }).draft;
  assert.notEqual(campaignRequestFingerprint(draft), campaignRequestFingerprint(changed));
});

test("ADS-CQ-16: a prepared campaign waits for the seller, it is never ACTIVE", () => {
  const quote = quoteCampaignDraft({ draft: draftWith({}), catalog: CATALOG, wallet: WALLET_OK });
  assert.equal(campaignPreparationAfterQuote(quote, false), "DRAFT");
  assert.equal(campaignPreparationAfterQuote(quote, true), "READY_FOR_OWNER_APPROVAL");
  const short = quoteCampaignDraft({
    draft: draftWith({}),
    catalog: CATALOG,
    wallet: { status: "AVAILABLE", availableMinor: 0, heldMinor: 0, currencyCode: "JOD" },
  });
  assert.equal(campaignPreparationAfterQuote(short, true), "AWAITING_PAYMENT_INTEGRATION");
});

test("ADS-CQ-17: an ended, paused or expired campaign is never served", () => {
  const now = new Date("2026-12-11T10:00:00.000Z");
  assert.equal(isCampaignServable({ status: "ACTIVE", expiresAt: new Date("2026-12-12T10:00:00.000Z"), now }), true);
  assert.equal(isCampaignServable({ status: "ACTIVE", expiresAt: new Date("2026-12-10T10:00:00.000Z"), now }), false);
  assert.equal(isCampaignServable({ status: "PAUSED", expiresAt: new Date("2026-12-12T10:00:00.000Z"), now }), false);
  assert.equal(isCampaignServable({ status: "ENDED", expiresAt: null, now }), false);
  assert.equal(
    isCampaignServable({ status: "ACTIVE", startsAt: new Date("2026-12-13T10:00:00.000Z"), now }),
    false,
  );
});

test("ADS-CQ-18: the audit trail records the change, the price and the budget", () => {
  const draft = draftWith({});
  const events = campaignAuditEvents(draft, quoteCampaignDraft({ draft, catalog: CATALOG, wallet: WALLET_OK }));
  assert.deepEqual(
    events.map((event) => event.type),
    ["CAMPAIGN_DRAFT_CHANGED", "CAMPAIGN_QUOTED", "CAMPAIGN_BUDGET_CHECKED"],
  );
  assert.equal(events[1]?.fields.totalMinor, "600");
  const refused = campaignAuditEvents(draft, quoteCampaignDraft({ draft: { ...draft, slot: null }, catalog: CATALOG, wallet: WALLET_OK }));
  assert.deepEqual(refused.map((event) => event.type), ["CAMPAIGN_DRAFT_CHANGED", "CAMPAIGN_NOT_QUOTABLE"]);
});

test("ADS-CQ-19: every slot in requirement 5 is a known slot", () => {
  // SEARCH (2026-12-16): Sponsored Search is sold in the conversation, per qualified click.
  assert.deepEqual([...AD_SLOTS], ["MAIN", "SIDEBAR", "TOP_BAR", "BELOW_ANSWER", "IN_CONVERSATION", "SHELF", "BOOST", "SEARCH"]);
});

test("ADS-CQ-20 (D5): an exact PERIOD price beats a per-day price for the same placement", () => {
  const mixed: CatalogRow[] = [
    { ...HERO, productId: "hero-7d", pricingUnit: "PERIOD", priceMinor: 1500, durationDays: 7 },
    { ...HERO, productId: "hero-day", pricingUnit: "DAY", priceMinor: 500, minDays: 3, maxDays: 30 },
  ];
  const product = (days: number) => draftWith({ campaignType: "PRODUCT", subjectId: "listing-1", slot: "MAIN", days });
  const exact = quoteCampaignDraft({ draft: product(7), catalog: mixed, wallet: WALLET_OK });
  assert.equal(exact.status, "QUOTED");
  if (exact.status === "QUOTED") {
    assert.equal(exact.lines[0]?.productId, "hero-7d", "the approved 7-day cell wins over the per-day row");
    assert.equal(exact.totalMinor, 1500);
  }
  // A duration the catalog does not sell as a fixed period still falls back to the per-day row.
  const other = quoteCampaignDraft({ draft: product(5), catalog: mixed, wallet: WALLET_OK });
  assert.equal(other.status, "QUOTED");
  if (other.status === "QUOTED") assert.equal(other.totalMinor, 2500);
});

test("ADS-CQ-21 (D2): a catalog row that claims STORE on TOP_BAR is still refused", () => {
  const wrong: CatalogRow = { ...TOP_BAR_PRICED, subjectKinds: ["LISTING", "STORE"] };
  const quote = quoteCampaignDraft({
    draft: draftWith({ campaignType: "STORE", slot: "TOP_BAR", days: 7 }),
    catalog: [wrong],
    wallet: WALLET_OK,
  });
  assert.equal(quote.status, "NOT_QUOTABLE");
  if (quote.status === "NOT_QUOTABLE") assert.equal(quote.code, "SUBJECT_NOT_ELIGIBLE");
  // The same rule, read on its own: TOP_BAR sells listings only; HERO and SIDEBAR sell both.
  assert.equal(subjectMayUsePlacement("TOP_BAR", "STORE", ["LISTING", "STORE"] as const), false);
  assert.equal(subjectMayUsePlacement("TOP_BAR", "LISTING", ["LISTING"] as const), true);
  assert.equal(subjectMayUsePlacement("HERO", "STORE", ["LISTING", "STORE"] as const), true);
  assert.equal(
    subjectMayUsePlacement("HERO", "STORE", ["LISTING"] as const),
    false,
    "the rule never grants more than the row",
  );
});

test("ADS-CQ-22 (D3): the preparation state is not a stored campaign status and not a review", () => {
  assert.deepEqual([...CAMPAIGN_PREPARATION_STATES], ["DRAFT", "READY_FOR_OWNER_APPROVAL", "AWAITING_PAYMENT_INTEGRATION"]);
  assert.deepEqual(
    [...STORED_CAMPAIGN_STATUSES],
    ["PENDING_PAYMENT", "ACTIVE", "PARTIAL", "ENDED", "CANCELLED", "PAYMENT_FAILED"],
  );
  const overlap = CAMPAIGN_PREPARATION_STATES.filter((state) =>
    (STORED_CAMPAIGN_STATUSES as readonly string[]).includes(state),
  );
  assert.deepEqual(overlap, [], "no preparation state is written as a campaign row status");
  assert.ok(!(CAMPAIGN_PREPARATION_STATES as readonly string[]).includes("ACTIVE"));
});

test("ADS-CQ-23 (D6): a paused campaign is not an active one", () => {
  assert.equal(campaignHasActivePlacement(["ACTIVE", "PAUSED"]), true);
  assert.equal(campaignHasActivePlacement(["PAUSED", "EXPIRED"]), false);
  assert.equal(campaignHasActivePlacement(["PAUSED"]), false);
  assert.equal(campaignHasActivePlacement([]), false);
});

test("ADS-CQ-24 (D5): two active cells for the same placement and duration are refused, not guessed", () => {
  const quote = quoteCampaignDraft({
    draft: draftWith({ campaignType: "PRODUCT", subjectId: "listing-1", slot: "MAIN", days: 7 }),
    catalog: [
      { ...HERO_PRICED, productId: "hero-7d-a" },
      { ...HERO_PRICED, productId: "hero-7d-b", priceMinor: 1600 },
    ],
    wallet: WALLET_OK,
  });
  assert.equal(quote.status, "NOT_QUOTABLE");
  if (quote.status === "NOT_QUOTABLE") {
    assert.equal(quote.code, "PRICING_AMBIGUOUS");
    assert.match(quote.message, /أكثر من سعر/);
  }
  // Two per-day cells are ambiguous for the same reason.
  const dayRow: CatalogRow = { ...HERO, productId: "hero-day-a", priceMinor: 500 };
  const twoDays = quoteCampaignDraft({
    draft: draftWith({ campaignType: "PRODUCT", subjectId: "listing-1", slot: "MAIN", days: 5 }),
    catalog: [dayRow, { ...dayRow, productId: "hero-day-b", priceMinor: 600 }],
    wallet: WALLET_OK,
  });
  assert.equal(twoDays.status, "NOT_QUOTABLE");
  if (twoDays.status === "NOT_QUOTABLE") assert.equal(twoDays.code, "PRICING_AMBIGUOUS");
});

test("ADS-CQ-25 (D5): a matching PERIOD cell that is not on sale is refused, never replaced by the DAY row", () => {
  const quote = quoteCampaignDraft({
    draft: draftWith({ campaignType: "PRODUCT", subjectId: "listing-1", slot: "MAIN", days: 7 }),
    catalog: [
      { ...HERO_PRICED, available: false, reason: "سعر هذا الموضع لم يعد ساريًا." },
      { ...HERO, productId: "hero-day", priceMinor: 500 },
    ],
    wallet: WALLET_OK,
  });
  assert.equal(quote.status, "NOT_QUOTABLE", "no silent switch to another price");
  if (quote.status === "NOT_QUOTABLE") {
    assert.equal(quote.code, "SUBJECT_NOT_ELIGIBLE");
    assert.match(quote.message, /لم يعد ساريًا/);
  }
});

test("ADS-CQ-26 (D5): the per-day row prices any allowed duration when no PERIOD cell matches", () => {
  const dayRow: CatalogRow = { ...HERO, productId: "hero-day", priceMinor: 500, minDays: 3, maxDays: 30 };
  const quote = quoteCampaignDraft({
    draft: draftWith({ campaignType: "PRODUCT", subjectId: "listing-1", slot: "MAIN", days: 5 }),
    catalog: [dayRow],
    wallet: WALLET_OK,
  });
  assert.equal(quote.status, "QUOTED");
  if (quote.status === "QUOTED") {
    assert.equal(quote.lines[0]?.pricingUnit, "DAY");
    assert.equal(quote.totalMinor, 2500);
  }
  const tooLong = quoteCampaignDraft({
    draft: draftWith({ campaignType: "PRODUCT", subjectId: "listing-1", slot: "MAIN", days: 31 }),
    catalog: [dayRow],
    wallet: WALLET_OK,
  });
  assert.equal(tooLong.status, "NOT_QUOTABLE");
  if (tooLong.status === "NOT_QUOTABLE") assert.equal(tooLong.code, "DURATION_NOT_PRICED");
});

test("ADS-CQ-27 (D2): a store placement may never be served on TOP_BAR, including a legacy row", () => {
  assert.equal(storePlacementMayServe("TOP_BAR"), false);
  assert.equal(storePlacementMayServe("HERO"), true);
  assert.equal(storePlacementMayServe("SIDEBAR"), true);
  assert.equal(storePlacementMayServe("FEATURED"), false);
});
