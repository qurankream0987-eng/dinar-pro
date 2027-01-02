/**
 * Jassim Ads — one conversational campaign draft, in the conversation.
 *
 * REUSE: this module adds no second campaign engine, no second pricing table and no second
 * placement catalog. It keeps only the *choices* the seller makes in conversation (campaign type,
 * subject, slot, days, products) and answers one question per turn: what does the server's own
 * catalog say this costs, is it eligible, and does the wallet cover it.
 *
 * Pricing rule (owner decision, requirement 14):
 *  - no price literal lives in this file; every amount comes from the catalog rows the server read
 *    (`promotion_products`, the existing central, admin-managed pricing configuration);
 *  - a slot with no approved catalog row is `NOT_CONFIGURED`, never priced by guess;
 *  - a row that exists but is not open for sale keeps its own reason and is refused;
 *  - the owner-approved HERO cells (3/8, 7/15, 14/27) and top-bar cells (3/3, 7/6, 14/10, 30/18)
 *    are catalog data. Until the top-bar placement product exists in the catalog, the top bar is
 *    reported as not configured instead of being priced from code.
 *
 * Rules held here, not in the model and not in the client:
 *  - a change of one choice keeps every other choice (the seller never starts again);
 *  - an amount or a balance received from a client is never accepted: the quote is recomputed from
 *    catalog rows and a wallet snapshot, both server-read;
 *  - a campaign never becomes ACTIVE here: activation needs a verified provider event, which lives
 *    in `payment-contract.ts` and does not run in this release.
 *
 * Pure and deterministic: no database, no network, no model, no clock of its own.
 */

import { daysLabel } from "../promotion-campaigns";
import { subjectMayUsePlacement, type PlacementSubjectKind } from "./placement-policy.ts";
import { placementIsServed } from "./catalog-cells.ts";
import { isShelfPlacement, SHELF_PROFILES, type ShelfPlacement } from "./shelf.ts";

export const CONVERSATIONAL_CAMPAIGN_VERSION = 1 as const;

/** The five Jassim Ads campaign types (requirement 4). Each keeps its own data. */
export const CAMPAIGN_TYPES = ["PRODUCT", "STORE", "SERVICE", "CONTEXTUAL", "MULTI_PRODUCT"] as const;
export type CampaignType = (typeof CAMPAIGN_TYPES)[number];

export const CAMPAIGN_TYPE_LABELS: Record<CampaignType, string> = {
  PRODUCT: "ترويج منتج",
  STORE: "ترويج متجر",
  SERVICE: "إعلان خدمة",
  CONTEXTUAL: "إعلان سياقي داخل المحادثة",
  MULTI_PRODUCT: "شريط متعدد المنتجات",
};

/** The five places an ad appears inside the JassimAI experience (requirement 5). */
export const AD_SLOTS = ["MAIN", "SIDEBAR", "TOP_BAR", "BELOW_ANSWER", "IN_CONVERSATION", "SHELF", "BOOST", "SEARCH"] as const;
export type AdSlot = (typeof AD_SLOTS)[number];

export const SLOT_LABELS: Record<AdSlot, string> = {
  MAIN: "الإعلان الرئيسي أعلى الواجهة",
  SIDEBAR: "الشريط الجانبي",
  TOP_BAR: "الشريط فوق المحادثة",
  BELOW_ANSWER: "وحدة أسفل إجابة جاسم",
  IN_CONVERSATION: "بطاقة إعلانية سياقية داخل المحادثة",
  // One shared sponsored shelf inside the conversation; its four shapes live in `shelf.ts`.
  SHELF: "السطح الإعلاني داخل المحادثة",
  // Product Boost (2026-12-15): its own placement, shown only in the labelled sponsored slots of
  // search and recommendations. Never organic, never the sidebar.
  BOOST: "ترويج المنتج في البحث والاقتراحات",
  // Sponsored Search (2026-12-16): a labelled result in search, paid per qualified click.
  SEARCH: "إعلان ممول في نتائج البحث",
};

/**
 * The catalog placement that already serves each slot. `null` means the serving catalog has no
 * placement product for that slot yet: the turn says so and suggests a slot that exists, and never
 * invents a price or silently moves the seller's choice.
 */
export const SLOT_CATALOG_PLACEMENT: Record<AdSlot, string | null> = {
  MAIN: "HERO",
  SIDEBAR: "SIDEBAR",
  TOP_BAR: "TOP_BAR",
  BELOW_ANSWER: null,
  IN_CONVERSATION: "SPONSORED_RECOMMENDATION",
  // The shelf placement is the one the seller chose (`draft.shelfPlacement`), not a fixed one.
  SHELF: null,
  BOOST: "PRODUCT_BOOST",
  SEARCH: "SPONSORED_SEARCH",
};

/** The slot a supported type falls back to when the seller named no slot. Never applied silently. */
export const DEFAULT_SLOT_FOR_TYPE: Record<CampaignType, AdSlot> = {
  PRODUCT: "MAIN",
  STORE: "SIDEBAR",
  SERVICE: "SIDEBAR",
  CONTEXTUAL: "IN_CONVERSATION",
  MULTI_PRODUCT: "TOP_BAR",
};

/** Seller choices recorded in the draft. Every field may be absent: the draft is built over turns. */
export type CampaignDraft = {
  version: typeof CONVERSATIONAL_CAMPAIGN_VERSION;
  draftId: string;
  campaignType: CampaignType | null;
  subjectId: string | null;
  subjectTitle: string | null;
  slot: AdSlot | null;
  days: number | null;
  productIds: string[];
  title: string | null;
  /** Set only for the shared shelf: which of the four shapes this campaign uses. */
  shelfPlacement?: ShelfPlacement | null;
  seq: number;
};

export function emptyCampaignDraft(draftId: string): CampaignDraft {
  return {
    version: CONVERSATIONAL_CAMPAIGN_VERSION,
    draftId,
    campaignType: null,
    subjectId: null,
    subjectTitle: null,
    slot: null,
    days: null,
    productIds: [],
    title: null,
    shelfPlacement: null,
    seq: 0,
  };
}

export type DraftChoice =
  | { kind: "TYPE"; campaignType: CampaignType }
  | { kind: "SUBJECT"; subjectId: string; subjectTitle?: string }
  | { kind: "SLOT"; slot: AdSlot }
  | { kind: "DAYS"; days: number }
  | { kind: "PRODUCTS"; productIds: string[] }
  | { kind: "TITLE"; title: string }
  /** The shared shelf's shape. It sets the slot and the subject kind together, never one of them. */
  | { kind: "SHELF_TYPE"; placement: ShelfPlacement };

export type DraftChoiceRejection = { code: "CHOICE_INVALID" | "CHOICE_UNKNOWN"; message: string };

const isType = (value: unknown): value is CampaignType => CAMPAIGN_TYPES.includes(value as CampaignType);
const isSlot = (value: unknown): value is AdSlot => AD_SLOTS.includes(value as AdSlot);

/** Longest duration any placement may run; catalog limits are checked again in the quote. */
const MAX_DAYS = 365;
/** Longest run a per-click budget is reserved for in one authorisation. */
export const MAX_CLICK_BUDGET_DAYS = 30;

/**
 * Applies one choice and keeps every other choice. The previous draft is returned unchanged when a
 * choice is invalid, so a bad turn cannot erase what the seller already picked.
 */
export function applyDraftChoice(
  draft: CampaignDraft,
  choice: DraftChoice,
): { draft: CampaignDraft; rejection?: DraftChoiceRejection } {
  const reject = (code: DraftChoiceRejection["code"], message: string) => ({ draft, rejection: { code, message } });
  switch (choice.kind) {
    case "TYPE": {
      if (!isType(choice.campaignType)) return reject("CHOICE_UNKNOWN", "نوع الحملة غير معروف.");
      const changesSubject = draft.campaignType !== choice.campaignType;
      return {
        draft: {
          ...draft,
          seq: draft.seq + 1,
          campaignType: choice.campaignType,
          ...(changesSubject ? { productIds: [] } : {}),
          ...(draft.title === null ? { title: CAMPAIGN_TYPE_LABELS[choice.campaignType] } : {}),
        },
      };
    }
    case "SUBJECT": {
      if (!choice.subjectId.trim()) return reject("CHOICE_INVALID", "العنصر المراد ترويجه مطلوب.");
      return {
        draft: {
          ...draft,
          seq: draft.seq + 1,
          subjectId: choice.subjectId.trim(),
          subjectTitle: choice.subjectTitle?.trim() || draft.subjectTitle,
        },
      };
    }
    case "SLOT": {
      if (!isSlot(choice.slot)) return reject("CHOICE_UNKNOWN", "موضع الإعلان غير معروف.");
      return { draft: { ...draft, seq: draft.seq + 1, slot: choice.slot } };
    }
    case "DAYS": {
      if (!Number.isInteger(choice.days) || choice.days < 1 || choice.days > MAX_DAYS)
        return reject("CHOICE_INVALID", "المدة يجب أن تكون عددًا صحيحًا من الأيام.");
      return { draft: { ...draft, seq: draft.seq + 1, days: choice.days } };
    }
    case "PRODUCTS": {
      const unique = [...new Set(choice.productIds.filter((id) => typeof id === "string" && id.trim()))];
      if (choice.productIds.length > 0 && unique.length === 0)
        return reject("CHOICE_INVALID", "لم يتم اختيار منتج معروف.");
      return { draft: { ...draft, seq: draft.seq + 1, productIds: unique.slice(0, 12) } };
    }
    case "TITLE": {
      if (!choice.title.trim()) return reject("CHOICE_INVALID", "عنوان الحملة مطلوب.");
      return { draft: { ...draft, seq: draft.seq + 1, title: choice.title.trim().slice(0, 120) } };
    }
    case "SHELF_TYPE": {
      if (!isShelfPlacement(choice.placement)) return reject("CHOICE_UNKNOWN", "نوع السطح الإعلاني غير معروف.");
      const profile = SHELF_PROFILES[choice.placement];
      const campaignType: CampaignType = profile.subject === "STORE" ? "STORE" : "PRODUCT";
      const changesSubject = draft.campaignType !== campaignType || draft.shelfPlacement !== choice.placement;
      return {
        draft: {
          ...draft,
          seq: draft.seq + 1,
          slot: "SHELF",
          shelfPlacement: choice.placement,
          campaignType,
          ...(changesSubject ? { productIds: [] } : {}),
          ...(draft.title === null ? { title: profile.title } : {}),
        },
      };
    }
    default:
      return reject("CHOICE_UNKNOWN", "اختيار غير معروف.");
  }
}

/** What the server read from the catalog for one placement product, in the market currency. */
export type CatalogRow = {
  productId: string;
  placement: string;
  /** Whether this product may promote a listing, a store, or both. */
  subjectKinds: readonly ("LISTING" | "STORE")[];
  pricingUnit: "DAY" | "PERIOD";
  priceMinor: number;
  durationDays: number;
  minDays?: number;
  maxDays?: number;
  currencyCode: string;
  /** False when the server found a reason this slot cannot be sold right now. */
  available: boolean;
  reason?: string;
  /**
   * Per-click placements (Sponsored Search, the contextual card): the approved price of one
   * qualified click. `priceMinor` is then the minimum daily budget, reserved per day of the run.
   */
  perClickMinor?: number;
};

/** The seller's own wallet, read on the server. Never sent by a client. */
export type WalletSnapshot =
  | { status: "AVAILABLE"; availableMinor: number; heldMinor: number; currencyCode: string }
  | { status: "UNAVAILABLE"; reason: string };

export type QuoteLine = {
  productId: string;
  placement: string;
  days: number;
  unitPriceMinor: number;
  priceMinor: number;
  pricingUnit: "DAY" | "PERIOD";
  currencyCode: string;
  /** Per-click placements only: the price of one qualified click; `priceMinor` is then a reserve. */
  perClickMinor?: number;
};

export type BudgetView =
  | { status: "SUFFICIENT"; availableMinor: number; totalMinor: number; remainingMinor: number }
  | { status: "INSUFFICIENT"; availableMinor: number; totalMinor: number; shortfallMinor: number }
  | { status: "WALLET_UNAVAILABLE"; reason: string };

export type QuoteRejectionCode =
  | "CAMPAIGN_INCOMPLETE"
  | "SLOT_NOT_CONFIGURED"
  | "PLACEMENT_NOT_SOLD"
  | "SUBJECT_NOT_ELIGIBLE"
  | "DURATION_NOT_PRICED"
  | "PRICE_CURRENCY_MISMATCH"
  | "PRICING_AMBIGUOUS";

export type CampaignQuote =
  | {
      status: "QUOTED";
      draftId: string;
      lines: QuoteLine[];
      totalMinor: number;
      currencyCode: string;
      budget: BudgetView;
      /** The seller's choices the server still needs before the campaign can be prepared. */
      missing: string[];
      /** True only when nothing is missing, the price is approved and the wallet covers it. */
      ready: boolean;
    }
  | { status: "NOT_QUOTABLE"; draftId: string; code: QuoteRejectionCode; message: string; missing: string[] };

const missingChoices = (draft: CampaignDraft): string[] => {
  const missing: string[] = [];
  if (!draft.campaignType) missing.push("campaignType");
  if (!draft.subjectId) missing.push("subjectId");
  if (!draft.slot) missing.push("slot");
  if (draft.days === null) missing.push("days");
  if (draft.campaignType === "MULTI_PRODUCT" && draft.productIds.length === 0) missing.push("productIds");
  return missing;
};

const subjectKindFor = (type: CampaignType): "LISTING" | "STORE" => (type === "STORE" ? "STORE" : "LISTING");

/**
 * Recomputes the campaign quote from the catalog and the wallet. The draft's own numbers are never
 * used: a changed duration is re-priced, and a price that the catalog no longer holds is refused
 * instead of being taken from the earlier turn.
 */
export function quoteCampaignDraft(input: {
  draft: CampaignDraft;
  catalog: readonly CatalogRow[];
  wallet: WalletSnapshot;
}): CampaignQuote {
  const { draft, catalog, wallet } = input;
  const missing = missingChoices(draft);
  if (missing.length) {
    return {
      status: "NOT_QUOTABLE",
      draftId: draft.draftId,
      code: "CAMPAIGN_INCOMPLETE",
      message: "أكمل نوع الحملة والعنصر والموضع والمدة.",
      missing,
    };
  }
  const slot = draft.slot as AdSlot;
  // The shared shelf resolves its placement from the seller's chosen shape, not from the slot table.
  const placement = slot === "SHELF" ? (draft.shelfPlacement ?? null) : SLOT_CATALOG_PLACEMENT[slot];
  const openSlots = (Object.keys(SLOT_CATALOG_PLACEMENT) as AdSlot[]).filter((key) => {
    const id = SLOT_CATALOG_PLACEMENT[key];
    return id !== null && catalog.some((candidate) => candidate.placement === id && candidate.available);
  });
  if (!placement) {
    return {
      status: "NOT_QUOTABLE",
      draftId: draft.draftId,
      code: "SLOT_NOT_CONFIGURED",
      message: `${SLOT_LABELS[slot]} غير مهيأ للبيع بعد.${openSlots.length ? ` المواضع المتاحة الآن: ${openSlots.map((key) => SLOT_LABELS[key]).join("، ")}.` : ""}`,
      missing: ["slot"],
    };
  }
  // A placement that has no serving surface is priced but not sold: the seller reads why, and no
  // amount is computed for something the product cannot show.
  if (!placementIsServed(placement)) {
    return {
      status: "NOT_QUOTABLE",
      draftId: draft.draftId,
      code: "PLACEMENT_NOT_SOLD",
      message: `${SLOT_LABELS[slot]} مسجّل بسعر معتمد، لكنه غير مهيأ للعرض بعد. لم أحسب أي مبلغ.`,
      missing: ["slot"],
    };
  }
  // A placement may sell one row per approved duration (PERIOD) or one per-day row (DAY). The row
  // is chosen by the seller's own duration; a duration the catalog does not sell is never priced.
  const placementRows = catalog.filter((candidate) => candidate.placement === placement);
  if (!placementRows.length) {
    return {
      status: "NOT_QUOTABLE",
      draftId: draft.draftId,
      code: "PLACEMENT_NOT_SOLD",
      message: "لا يوجد سعر معتمد لهذا الموضع في سوقك. لم أحسب أي مبلغ.",
      missing: ["slot"],
    };
  }
  const wantedDays = draft.days as number;
  // D5: a product that sells this exact duration wins over a per-day product. The per-day row is
  // the fallback only when the catalog holds no product for the duration the seller named.
  // A per-click row is sold by the day (a daily budget reserved for each day of the run), never as
  // a fixed one-day period.
  const exactPeriod = placementRows.filter(
    (candidate) => candidate.pricingUnit === "PERIOD" && !candidate.perClickMinor && candidate.durationDays === wantedDays,
  );
  const dayRows = placementRows.filter((candidate) => candidate.pricingUnit === "DAY" || Boolean(candidate.perClickMinor));
  const candidates = exactPeriod.length ? exactPeriod : dayRows;
  // D5: two active cells for one placement and duration are ambiguous. The server does not pick
  // whichever row the database returned first; it refuses and shows no amount.
  if (candidates.length > 1) {
    return {
      status: "NOT_QUOTABLE",
      draftId: draft.draftId,
      code: "PRICING_AMBIGUOUS",
      message: "يوجد أكثر من سعر معتمد مطابق لهذا الموضع والمدة. لم أحسب أي مبلغ.",
      missing: [],
    };
  }
  const row = candidates[0];
  if (!row) {
    return {
      status: "NOT_QUOTABLE",
      draftId: draft.draftId,
      code: "DURATION_NOT_PRICED",
      message: `${SLOT_LABELS[slot]} يُباع للمدد: ${[...new Set(placementRows.map((candidate) => candidate.durationDays))].sort((a, b) => a - b).map((days) => `${days}`).join("، ")} يومًا. اختر إحدى هذه المدد.`,
      missing: ["days"],
    };
  }
  if (!row.available) {
    return {
      status: "NOT_QUOTABLE",
      draftId: draft.draftId,
      code: "SUBJECT_NOT_ELIGIBLE",
      message: row.reason ?? "هذا الموضع غير متاح لحملتك الآن.",
      missing: ["slot"],
    };
  }
  const subjectKind: PlacementSubjectKind =
    slot === "SHELF" && draft.shelfPlacement ? SHELF_PROFILES[draft.shelfPlacement].subject : subjectKindFor(draft.campaignType as CampaignType);
  // D2: the owner rule wins over a catalog row that claims more (for example a STORE on TOP_BAR).
  if (!subjectMayUsePlacement(row.placement, subjectKind, row.subjectKinds)) {
    // A placement rule read from the catalog, not invented here: a listing slot stays a listing slot.
    return {
      status: "NOT_QUOTABLE",
      draftId: draft.draftId,
      code: "SUBJECT_NOT_ELIGIBLE",
      message: draft.campaignType === "STORE" ? "هذا الموضع يعرض منتجات فقط، لا المتاجر." : "هذا الموضع للمتاجر فقط.",
      missing: ["slot"],
    };
  }
  const days = draft.days as number;
  const byDay = row.pricingUnit === "DAY" || Boolean(row.perClickMinor);
  const minDays = byDay ? (row.minDays ?? 1) : row.durationDays;
  const maxDays = byDay ? (row.maxDays ?? (row.perClickMinor ? MAX_CLICK_BUDGET_DAYS : MAX_DAYS)) : row.durationDays;
  if (days < minDays || days > maxDays) {
    return {
      status: "NOT_QUOTABLE",
      draftId: draft.draftId,
      code: "DURATION_NOT_PRICED",
      message:
        byDay
          ? `المدة المسموحة لهذا الموضع من ${minDays} إلى ${maxDays} يومًا.`
          : `هذا الموضع يُباع لمدة ${daysLabel(row.durationDays)} محددة.`,
      missing: ["days"],
    };
  }
  const totalMinor = byDay ? row.priceMinor * days : row.priceMinor;
  if (wallet.status === "AVAILABLE" && wallet.currencyCode !== row.currencyCode) {
    return {
      status: "NOT_QUOTABLE",
      draftId: draft.draftId,
      code: "PRICE_CURRENCY_MISMATCH",
      message: "عملة المحفظة تختلف عن عملة سعر الموضع؛ لم أحسب أي مبلغ.",
      missing: [],
    };
  }
  const budget: BudgetView =
    wallet.status === "AVAILABLE"
      ? wallet.availableMinor >= totalMinor
        ? {
            status: "SUFFICIENT",
            availableMinor: wallet.availableMinor,
            totalMinor,
            remainingMinor: wallet.availableMinor - totalMinor,
          }
        : {
            status: "INSUFFICIENT",
            availableMinor: wallet.availableMinor,
            totalMinor,
            shortfallMinor: totalMinor - wallet.availableMinor,
          }
      : { status: "WALLET_UNAVAILABLE", reason: wallet.reason };
  return {
    status: "QUOTED",
    draftId: draft.draftId,
    lines: [
      {
        productId: row.productId,
        placement: row.placement,
        days,
        unitPriceMinor: row.priceMinor,
        priceMinor: totalMinor,
        pricingUnit: row.pricingUnit,
        currencyCode: row.currencyCode,
        ...(row.perClickMinor ? { perClickMinor: row.perClickMinor } : {}),
      },
    ],
    totalMinor,
    currencyCode: row.currencyCode,
    budget,
    missing: [],
    ready: budget.status === "SUFFICIENT",
  };
}

/**
 * Where the conversation's campaign DRAFT stands. This is a preparation state, not a stored
 * campaign row and not a review: no code here writes `promotion_campaigns`, and `ACTIVE` is never
 * produced.
 *
 * D3: the review lifecycle is a different thing. It lives in `moderation.ts` (SUBMITTED, IN_REVIEW,
 * CHANGES_REQUESTED, APPROVED, REJECTED), it has no table in this release, so a campaign here
 * cannot enter it and no review state is stored. The word APPROVAL in the middle state below means
 * only "the seller may now review and hand this to the owner"; nothing is recorded as reviewed.
 */
export const CAMPAIGN_PREPARATION_STATES = ["DRAFT", "READY_FOR_OWNER_APPROVAL", "AWAITING_PAYMENT_INTEGRATION"] as const;
export type CampaignPreparationState = (typeof CAMPAIGN_PREPARATION_STATES)[number];

/** The statuses a stored `promotion_campaigns` row may hold (the table's own CHECK, unchanged). */
export const STORED_CAMPAIGN_STATUSES = [
  "PENDING_PAYMENT",
  "ACTIVE",
  "PARTIAL",
  "ENDED",
  "CANCELLED",
  "PAYMENT_FAILED",
] as const;
export type StoredCampaignStatus = (typeof STORED_CAMPAIGN_STATUSES)[number];

/**
 * The preparation state the conversation may show. It never reads as ACTIVE before a provider
 * confirms a payment, and a missing wallet does not block the draft or the review step (D4): it
 * only means the campaign cannot be paid and therefore cannot start.
 */
export function campaignPreparationAfterQuote(quote: CampaignQuote, prepared: boolean): CampaignPreparationState {
  if (quote.status !== "QUOTED") return "DRAFT";
  if (!prepared) return "DRAFT";
  if (quote.budget.status === "WALLET_UNAVAILABLE") return "AWAITING_PAYMENT_INTEGRATION";
  if (!quote.ready) return "AWAITING_PAYMENT_INTEGRATION";
  return "READY_FOR_OWNER_APPROVAL";
}

/**
 * D6: a campaign counts as active only while a placement is delivering now. A paused campaign is
 * not active and is not listed under the active scope.
 */
export function campaignHasActivePlacement(statuses: readonly string[]): boolean {
  return statuses.includes("ACTIVE");
}

/**
 * A campaign shows to viewers only while it is live and unexpired. An ended, paused or expired
 * campaign is never served, whatever the model says.
 */
export function isCampaignServable(input: {
  /** A stored campaign or placement status, for example `promotion_campaigns.status`. */
  status: string;
  startsAt?: Date | null;
  expiresAt?: Date | null;
  now: Date;
}): boolean {
  if (input.status !== "ACTIVE") return false;
  if (input.startsAt && input.startsAt.getTime() > input.now.getTime()) return false;
  if (!input.expiresAt) return true;
  return input.expiresAt.getTime() > input.now.getTime();
}

/**
 * A repeat of the same request is the same request: the fingerprint is derived from the choices
 * only, so a retried turn, a double tap and a reload all address one open draft.
 */
export function campaignRequestFingerprint(draft: CampaignDraft): string {
  return [
    draft.draftId,
    draft.campaignType ?? "-",
    draft.subjectId ?? "-",
    draft.slot ?? "-",
    draft.shelfPlacement ?? "-",
    draft.days === null ? "-" : String(draft.days),
    [...draft.productIds].sort().join("+") || "-",
  ].join(":");
}

export type CampaignAuditEvent = {
  type: "CAMPAIGN_DRAFT_CHANGED" | "CAMPAIGN_QUOTED" | "CAMPAIGN_NOT_QUOTABLE" | "CAMPAIGN_BUDGET_CHECKED";
  draftId: string;
  fields: Record<string, string>;
};

/** The audit trail of one turn: what changed, what was priced, what the budget said. */
export function campaignAuditEvents(draft: CampaignDraft, quote: CampaignQuote): CampaignAuditEvent[] {
  const changed: Record<string, string> = {
    campaignType: draft.campaignType ?? "",
    subjectId: draft.subjectId ?? "",
    slot: draft.slot ?? "",
    days: draft.days === null ? "" : String(draft.days),
    seq: String(draft.seq),
  };
  const events: CampaignAuditEvent[] = [{ type: "CAMPAIGN_DRAFT_CHANGED", draftId: draft.draftId, fields: changed }];
  if (quote.status === "NOT_QUOTABLE") {
    events.push({
      type: "CAMPAIGN_NOT_QUOTABLE",
      draftId: draft.draftId,
      fields: { code: quote.code, missing: quote.missing.join(",") },
    });
    return events;
  }
  events.push({
    type: "CAMPAIGN_QUOTED",
    draftId: draft.draftId,
    fields: {
      totalMinor: String(quote.totalMinor),
      currencyCode: quote.currencyCode,
      placement: quote.lines[0]?.placement ?? "",
      days: String(quote.lines[0]?.days ?? ""),
    },
  });
  events.push({
    type: "CAMPAIGN_BUDGET_CHECKED",
    draftId: draft.draftId,
    fields: { status: quote.budget.status },
  });
  return events;
}
