/**
 * Intent Router v2 — wraps the app's existing deterministic intent functions
 * (import only, zero edits to existing files), then applies ordered root-cause
 * corrections from design-lab/INTENT-FIXES.md and v2 failures.
 *
 * Single hook point for future feature-flagged integration:
 *   const intent = process.env.ROUTER_V2 === "1" ? routeIntentV2(message, ctx).intent : existingIntent;
 */
import {
  addToCartIntent,
  authIntentMode,
  backIntent,
  promotionIntent,
  recommendationIntent,
  stripCorrectionPrefix,
  surfaceIntent,
} from "../../../artifacts/api-server/src/ai/intent.ts";
import { hasExplicitMarketplaceSearchIntent } from "../../../artifacts/api-server/src/ai/marketplace-intent.ts";
import {
  contextText,
  correction,
  priceEdit,
  quoteRequest,
  statusQuestion,
} from "../../../artifacts/api-server/src/ai/context-intent.ts";
import { isAiUsageQuestion } from "../../../artifacts/api-server/src/ai/usage-intent.ts";
import {
  adsCampaignAction,
  adsDaysIn,
} from "../../../artifacts/api-server/src/ai/task-session/ads-conversation-intent.ts";
import {
  normalizeMarketplaceText,
  parseContextualReference,
  parseNumericMentions,
  parseResultReference,
} from "../../../artifacts/api-server/src/ai/arabic-normalization.ts";
import {
  extractCity,
  isAskPriceV2,
  isDealThreadV2,
  isDraftCancelBase,
  isDraftCancelV2,
  isFalsePositiveAdApprove,
  isFalsePositiveAdDetailsQuota,
  isFalsePositiveAdSlotSearch,
  isFollowupRefV2,
  isGreetingV2,
  isLeadingDiscoverySearch,
  isPlanQuestionV2,
  isPriceEditV2,
  isPromoteV2,
  isSearchFilterFollowupV2,
  isSellDraftV2,
} from "./rules.ts";
import type { RouterV2Context, RouterV2Decision, RouterV2Intent } from "./types.ts";

export interface RouteOptions {
  /** When true, emit FOLLOWUP_REF for ordinal/contextual follow-ups (used in v2 eval). */
  enableFollowupRef?: boolean;
}

export function routeIntentV2(
  message: string,
  context: RouterV2Context = {},
  options: RouteOptions = {},
): RouterV2Decision {
  const signals: string[] = [];
  const norm = normalizeMarketplaceText(message);
  void contextText(message);

  // ── Step 1: Run existing deterministic parsers (read-only imports) ──────────
  const mentions = parseNumericMentions(norm);
  const priceMention =
    mentions.find((m) => m.kind === "PRICE") ??
    mentions.find((m) => m.kind === "GENERAL" && m.value >= 10);
  const edit = priceEdit(message);
  const price = edit?.amount ?? priceMention?.value;
  const durationDays = adsDaysIn(message) ?? undefined;
  const city = extractCity(message);

  const surface = surfaceIntent(message);
  const auth = authIntentMode(message);
  const promo = promotionIntent(message);
  const ads = adsCampaignAction(message);
  const status = statusQuestion(message);
  const rec = recommendationIntent(message);
  const cart = addToCartIntent(message);
  const back = backIntent(message);
  const corr = correction(message);
  const usage = isAiUsageQuestion(message);
  const quote = quoteRequest(message);
  const search = hasExplicitMarketplaceSearchIntent(message);
  const draftCancelBase = isDraftCancelBase(message);
  const ctxRef =
    parseContextualReference(message, { correction: Boolean(corr) }) ??
    parseContextualReference(stripCorrectionPrefix(message), { correction: true });
  const resRef =
    parseResultReference(message) ??
    parseResultReference(stripCorrectionPrefix(message));

  if (surface) signals.push(`surface:${surface}`);
  if (auth) signals.push(`auth:${auth}`);
  if (promo) signals.push(`promo:${promo.kind}`);
  if (ads) signals.push(`ads:${ads.kind}`);
  if (status) signals.push(`status:${status.subject}`);
  if (rec) signals.push("rec");
  if (cart) signals.push("cart");
  if (back || corr?.back) signals.push("back");
  if (usage) signals.push("usage");
  if (quote) signals.push("quote");
  if (edit) signals.push(`priceEdit:${edit.amount ?? "dir"}`);
  if (search) signals.push("search");
  if (draftCancelBase) signals.push("draftCancel");
  if (resRef || ctxRef) signals.push("followupRef");

  // ── Step 2: Baseline decision (exact mirror of existing routing order) ──────
  let baseIntent: RouterV2Intent = "UNKNOWN";
  let baseSource = "none";

  if (back || corr?.back) {
    baseIntent = "BACK";
    baseSource = "intent.backIntent";
  } else if (surface === "LOGOUT" || surface === "AUTH" || auth) {
    baseIntent = "AUTH";
    baseSource = "intent.authIntentMode/surfaceIntent";
  } else if (surface === "CHECKOUT") {
    baseIntent = "CHECKOUT";
    baseSource = "intent.surfaceIntent";
  } else if (surface === "CART" || cart) {
    baseIntent = "CART";
    baseSource = "intent.addToCartIntent/surfaceIntent";
  } else if (surface === "POLICIES") {
    baseIntent = "POLICY";
    baseSource = "intent.surfaceIntent";
  } else if (surface === "ORDERS" || status?.subject === "ORDER") {
    baseIntent = "ORDER_STATUS";
    baseSource = "intent.surfaceIntent/statusQuestion";
  } else if (usage) {
    baseIntent = "PLAN_QUESTION";
    baseSource = "usage-intent.isAiUsageQuestion";
  } else if (draftCancelBase) {
    baseIntent = "CANCEL_DRAFT";
    baseSource = "draft-actions.CANCEL";
  } else if (promo?.kind === "ACTION" || promo?.kind === "EXPLAIN" || promo?.kind === "ADVICE") {
    baseIntent = "PROMOTE_AD";
    baseSource = `intent.promotionIntent:${promo.kind}`;
  } else if (ads && ads.kind !== "CONFIRM_STOP" && ads.kind !== "CANCEL_STOP") {
    baseIntent = "PROMOTE_AD";
    baseSource = `ads-conversation-intent:${ads.kind}`;
  } else if (status?.subject === "OFFER") {
    baseIntent = "DEAL";
    baseSource = "context-intent.statusQuestion:OFFER";
  } else if (quote) {
    baseIntent = "ASK_PRICE";
    baseSource = "context-intent.quoteRequest";
  } else if (edit) {
    baseIntent = "EDIT_LISTING";
    baseSource = "context-intent.priceEdit";
  } else if (surface === "SELL") {
    baseIntent = "SELL_DRAFT";
    baseSource = "intent.surfaceIntent:SELL";
  } else if (rec) {
    baseIntent = "RECOMMENDATION";
    baseSource = "intent.recommendationIntent";
  } else if (search) {
    baseIntent = "SEARCH";
    baseSource = "marketplace-intent.hasExplicitMarketplaceSearchIntent";
  }

  const out = (
    intent: RouterV2Intent,
    source: string,
    correctionRule?: string,
  ): RouterV2Decision => ({
    intent,
    baseIntent,
    corrected: intent !== baseIntent,
    ...(correctionRule ? { correctionRule } : {}),
    source,
    ...(price !== undefined ? { price } : {}),
    ...(city !== undefined ? { city } : {}),
    ...(durationDays !== undefined ? { durationDays } : {}),
    rawSignals: signals,
  });

  // ── Step 3: Non-destructive v2 corrections (only known root-cause defects) ─
  // 3a. Never override clear core surfaces that have 100% accuracy.
  if (
    baseIntent === "BACK" ||
    baseIntent === "AUTH" ||
    baseIntent === "CHECKOUT" ||
    baseIntent === "CART" ||
    baseIntent === "POLICY" ||
    baseIntent === "ORDER_STATUS" ||
    (baseIntent === "RECOMMENDATION" && !isDealThreadV2(message))
  ) {
    return out(baseIntent, baseSource);
  }

  // 3b. Draft cancellation (Root Cause 2 / KF-04, CD-01..CD-08; beats ads:STOP_CAMPAIGN collision on CD-06)
  if (baseIntent === "CANCEL_DRAFT" || isDraftCancelV2(message)) {
    return out(
      "CANCEL_DRAFT",
      "v2.isDraftCancelV2",
      baseIntent === "CANCEL_DRAFT" ? undefined : "RC2_DRAFT_CANCEL",
    );
  }

  // 3c. Plan / quota / upgrade questions (Root Cause 5 & PL-02/PL-06/PL-07 collisions)
  if (
    baseIntent === "PLAN_QUESTION" ||
    (baseIntent === "PROMOTE_AD" && ads?.kind === "CAMPAIGN_DETAILS" && isFalsePositiveAdDetailsQuota(message)) ||
    isPlanQuestionV2(message)
  ) {
    return out(
      "PLAN_QUESTION",
      baseIntent === "PLAN_QUESTION" ? baseSource : "v2.isPlanQuestionV2",
      baseIntent === "PLAN_QUESTION" ? undefined : "RC5_PLAN_QUESTION",
    );
  }

  // 3d. Deal thread phrases & ads:APPROVE / RECOMMENDATION collisions (Root Cause 4 & 9 / DL-*, DT-*)
  if (
    baseIntent === "DEAL" ||
    (baseIntent === "PROMOTE_AD" && ads?.kind === "APPROVE" && !context.hasActiveAdFlow && isFalsePositiveAdApprove(message)) ||
    ((baseIntent === "UNKNOWN" || baseIntent === "RECOMMENDATION") && isDealThreadV2(message))
  ) {
    return out(
      "DEAL",
      baseIntent === "DEAL" ? baseSource : "v2.isDealThreadV2",
      baseIntent === "DEAL" ? undefined : "RC4_DEAL_COLLISION",
    );
  }

  // 3e. Search collision with ads:SLOT ("اعرض لي نتائج البحث عن تويوتا برادو" — SR-28)
  if (baseIntent === "PROMOTE_AD" && ads?.kind === "SLOT" && isFalsePositiveAdSlotSearch(message)) {
    return out("SEARCH", "v2.guardAdSlotSearch", "RC4_AD_SLOT_SEARCH");
  }

  // 3f. Jassim Ads / Promote v2 (PR-16 & AD-* gaps) — beats false search match
  if (baseIntent === "PROMOTE_AD" || isPromoteV2(message)) {
    return out(
      "PROMOTE_AD",
      baseIntent === "PROMOTE_AD" ? baseSource : "v2.isPromoteV2",
      baseIntent === "PROMOTE_AD" ? undefined : "RC4_PROMOTE_V2",
    );
  }

  // 3g. Multi-turn follow-up reference / search filter refinement (when enabled by caller/eval or active visible results)
  if (
    (options.enableFollowupRef || context.hasVisibleResults || context.previousIntent === "SEARCH") &&
    baseIntent !== "ASK_PRICE" &&
    baseIntent !== "EDIT_LISTING" &&
    baseIntent !== "SELL_DRAFT"
  ) {
    if (isSearchFilterFollowupV2(message)) {
      return out("SEARCH", "v2.followupFilterSearch", "MT_FILTER_SEARCH");
    }
    if (
      (options.enableFollowupRef || context.hasVisibleResults) &&
      (Boolean(resRef || ctxRef) || isFollowupRefV2(message))
    ) {
      return out("FOLLOWUP_REF", "v2.followupRef", "MT_FOLLOWUP_REF");
    }
  }

  // 3h. Price edit gaps (Root Cause 7 / ED-01, ED-03, ED-11)
  if (baseIntent === "EDIT_LISTING" || isPriceEditV2(message)) {
    return out(
      "EDIT_LISTING",
      baseIntent === "EDIT_LISTING" ? baseSource : "v2.isPriceEditV2",
      baseIntent === "EDIT_LISTING" ? undefined : "RC7_PRICE_EDIT",
    );
  }

  // 3i. Discovery verb search vs false SELL collision (Root Cause 6 / SR-05, SR-16, SR-17, SR-19)
  if (baseIntent === "SELL_DRAFT" && isLeadingDiscoverySearch(message) && search) {
    return out("SEARCH", "v2.leadingDiscoverySearch", "RC6_SEARCH_OVER_SELL");
  }

  // 3j. Greeting fast-path (Root Cause 3 / GR-01..GR-08)
  if (baseIntent === "UNKNOWN" && isGreetingV2(message)) {
    return out("GREETING", "v2.isGreetingV2", "RC3_GREETING");
  }

  // 3k. Ask price & bare price reply (Root Cause 1 / KF-01, AP-01..AP-12)
  // Also handles previousIntent === "ASK_PRICE" | "SELL_DRAFT" | "EDIT_LISTING" for bare price follow-ups.
  if (
    baseIntent === "ASK_PRICE" ||
    (baseIntent === "UNKNOWN" && isAskPriceV2(message, mentions)) ||
    (baseIntent === "UNKNOWN" &&
      (context.previousIntent === "ASK_PRICE" || context.previousIntent === "SELL_DRAFT") &&
      mentions.length > 0 &&
      norm.split(" ").length <= 4)
  ) {
    return out(
      "ASK_PRICE",
      baseIntent === "ASK_PRICE" ? baseSource : "v2.isAskPriceV2",
      baseIntent === "ASK_PRICE" ? undefined : "RC1_ASK_PRICE",
    );
  }

  // 3l. Iraqi & MSA sell draft gaps (Root Cause 8 / SL-13, SL-14, SL-19)
  if (baseIntent === "SELL_DRAFT" || (baseIntent === "UNKNOWN" && isSellDraftV2(message))) {
    return out(
      "SELL_DRAFT",
      baseIntent === "SELL_DRAFT" ? baseSource : "v2.isSellDraftV2",
      baseIntent === "SELL_DRAFT" ? undefined : "RC8_SELL_DRAFT",
    );
  }

  // 3m. Iraqi/Jordanian leading discovery search (SR-05, SR-16, SR-19)
  if (baseIntent === "UNKNOWN" && isLeadingDiscoverySearch(message)) {
    return out("SEARCH", "v2.isLeadingDiscoverySearch", "RC6_DISCOVERY_SEARCH");
  }

  // Fallback: preserve exact baseline decision (including UNKNOWN for skipped time-edit & photo cases)
  return out(baseIntent, baseSource);
}
