import { withPriceViewer } from "../lib/trader-prices";
import { withoutEndedTrialLinks } from "../lib/trial-accounts";
import { recordListingView } from "../lib/listing-views";
import { quickSellEnabled, sellerBrand } from "../ai/quick-sell";
import { countAr } from "../lib/arabic-count";
import { warm, warmWordingEnabled } from "../lib/warm-wording";
import { fittingOfferLine } from "../lib/fitting-offers";
import { unifiedConnectCards } from "../connect/conversation";
import type { ListingEditExtractor } from "../ai/listing-edit-extraction";
import { CountryLegalReadinessError } from "../lib/country-legal-readiness";
import { replyDraftSender, withReplyDraftSink } from "../ai/reply-draft-stream";
import { cancelTurn, runCancellableTurn, TurnCancelledError } from "../ai/turn-cancel";
import { refreshMerchantPolicyPayload } from "../ai/merchant-policy-turn";
import { withSpokenTurn } from "../ai/conversation-guidance";
import { withTurnText } from "../lib/complements";
import { merchantPoliciesEnabled } from "../lib/merchant-policies/enforcement";
import { catalogImportEnabled } from "../lib/catalog-import/flag";
import { withoutModelCardFences } from "../ai/model-card-fences";
import { dealCardFor } from "../lib/deal-payments/service";
import { dealPaymentsEnabled, dealTermsEnabled } from "../lib/deal-payments/flag";
import { cardSourceForResults, issueCardForSearchReply, smartStoreCardsEnabled } from "../lib/smart-store-cards";
import { isChatVideoPath, MAX_CHAT_VIDEOS, verifyChatVideo } from "../lib/chat-video";
import { type AiCallRecord } from "../lib/ai-spend";
import { getCommercialPolicy } from "../lib/commercial-policy";
import { NO_CAPACITY_MESSAGE } from "../ai/model-routing";
import { isVisualSearchPath, loadVisualSearchImage, MAX_VISUAL_SEARCH_IMAGES } from "../lib/visual-search-images";
import { unavailableCapability } from "../ai/capability-honesty";
import { isDocumentQuestion, isImageQuestion, isNeutralAttachmentMessage, NEUTRAL_ATTACHMENT_QUESTION, createVisualAnalyzer, visionModel, rankVisualMatches, visualFallbackTerms, visualSearchTerms, type VisualAnalysis, type VisualAnalyzer } from "../ai/visual-search";
import { UniversalCardsPayloadSchema } from "@workspace/api-zod/connect";
import type { DomainSearchProvider } from "../connect/domains";
import {
  SMART_STATE_KINDS,
  executeGuestModelTurn,
  isGroundedSellerDraftRequest,
  modelFailureMessage,
  prepareGuestModelTurn,
} from "../ai/smart-turn";
import { refreshNegotiationPayload } from "../ai/negotiation-turn";
import { isDealPhotoCommand, refreshInquiryPayload } from "../ai/inquiry-turn";
import { buildCardEnvelope, parseCardReferenceToken } from "../ai/card-envelope";
import { draftTaskId, handleCardAction, registerDraftActionHandler } from "../ai/card-action-gateway";
import { applyDraftCardEdits } from "../ai/card-draft-edit";
import { parseTaskSession } from "../ai/task-session/task-session";
import { parseCardActionEvent } from "@workspace/api-zod/card-action";
import { CardEnvelopeSchema, CardPresentationSchema, ComposedSurfaceSchema, ResultCompositionSchema } from "@workspace/api-zod/surface-composition";
import { acknowledgeClientAction, refreshControlPayload } from "../ai/product-control-turn";
import { aiUsageSummary, guestIdUsageKey, guestUsageKey, releaseAiUsage, reserveAiUsage, settleAiUsage, type AiUsageMeasurement, type AiUsageOwner, type AiUsageRefusal } from "../lib/ai-usage";
import { countGuestAddressReply, guestAddressDayLimited, guestIdFor, guestPolicyV2 } from "../lib/guest-policy";
import { usageLimitMessage } from "../ai/usage-turn";
import {
  AIProviderError,
  type ConversationModelGateway,
} from "../ai/model-gateway";
import { conversationTitle } from "../ai/conversation-title";
import {
  isSafeGuestHandoffText,
  sanitizeGuestHandoffMessages,
} from "../ai/guest-handoff";
import { ConversationDraft, guestDraftBlockPayload, guestDraftPayload, isGeneralRequest, listingDraft, resumableDraftPayload } from "../ai/listing-draft";
import { draftFieldEdit } from "../ai/draft-field-edit";
import { isPublishDraftRequest } from "../ai/draft-actions";
import { lookingFor } from "../ai/spoken-commands";
import { tellAboutResult } from "../ai/arabic-normalization";
import { contextualQuery, normalizeSearch, resultPosition } from "../ai/search-context";
import { accountNeed, addToCartIntent, authIntentMode, wantsJassimPlan, surfaceIntent } from "../ai/intent";
import { parseStructuredSearch } from "../ai/search-query";
import {
  hasExplicitMarketplaceSearchIntent,
  isVagueRequest,
  ASKS_ADVICE,
} from "../ai/marketplace-intent";
import { SearchStateInput } from "../ai/search-state";
import {
  applyEmploymentAction,
  employmentStateExpiry,
  refreshEmploymentPayload,
} from "../ai/employment-turn";
import {
  deliveryStateExpiry,
  refreshDeliveryPayload,
  storableDeliveryPayload,
} from "../ai/delivery-turn";
import { guestComparison, normalizeBuyerText, PRONOUN_PURCHASE, refreshPurchaseReview } from "../ai/buyer-turn";
import {
  applyPromotionAction,
  promotionStateExpiry,
  refreshPromotionPayload,
} from "../ai/promotion-turn";
import { driverStateExpiry, refreshDriverPayload } from "../ai/driver-turn";
import { parseCommandNumbers, pendingActionLapsed } from "../ai/action-foundation";
import { guestStoreLinkMessage } from "../ai/connect-store-link-turn";
import { connectJoinIntent, connectJoinTurn } from "../ai/connect-merchant-turn";
import { connectEnabled } from "../connect/access-gate";
import { buysShownItem } from "../ai/direct-order-turn";
import { boundedItemRelaxation, isDescriptiveOnly, isRequestOnly, itemTokens } from "../lib/arabic-search-terms";
import { executeListingFactQuestion } from "../ai/listing-fact-question";
import { refreshBusinessPayload, type BusinessPayload } from "../ai/business-turn";
import { recordSellerEmployeeDraftBindingTx } from "../lib/business-delegations";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import express, { Router, type Request, type Response } from "express";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  conversationSurfaceTokenSchema,
  ProductControlPayload,
  TutorialLearningEventInputSchema,
  TutorialLearningEventSchema,
  TutorialLearningEventsResponseSchema,
  TutorialPayloadSchema,
} from "@workspace/api-zod/conversation-runtime";
import {
  aiResultSets,
  aiUiBlocks,
  conversations,
  db,
  messages,
  tutorialLearningEvents,
} from "@workspace/db";
import {
  AcknowledgeAiControlActionBody,
  AcknowledgeAiControlActionParams,
  AcknowledgeAiControlActionResponse,
  AddAiListingToCartBody,
  AddAiListingToCartResponse,
  ApplyAiEmploymentActionBody,
  ApplyAiEmploymentActionParams,
  ApplyAiEmploymentActionResponse,
  ApplyAiListingManagementPreviewBody,
  ApplyAiListingManagementPreviewParams,
  ApplyAiListingManagementPreviewResponse,
  ApplyAiPromotionActionResponse,
  CreateAiGuestHandoffBody,
  CreateAiGuestHandoffResponse,
  CreateAiConversationResponse,
  GetAiConversationParams,
  CopyAiConversationBody,
  CopyAiConversationParams,
  CopyAiConversationResponse,
  RenameAiConversationBody,
  RenameAiConversationResponse,
  GetAiConversationResponse,
  GetAiConversationsResponse,
  GetAiUnfinishedResponse,
  SendAiConversationTurnBody,
  SendAiConversationTurnParams,
  TranscribeAiVoiceMessageResponse,
} from "@workspace/api-zod";
import { requireAuth } from "../lib/auth";
import { GUEST_BIRD_SIGNUP_MESSAGE, isGuestJassimBirdMessage } from "../ai/jassim-bird-turn";
import { connectTrialEndedNotice } from "../connect/access-gate";
import { countPlanAdvisorEvent, dismissPlanSuggestion, planAdvisorEnabled, planAdvisorStats, planCardForRefusal, PLAN_ADVISOR_TARGETS, PLAN_ADVISOR_TRIGGERS } from "../lib/plan-advisor";
import { voiceConsent } from "../lib/voice-consent";
import { keyterms, marketTitles, transcribe, TranscriptionFailed, transcriptionModels } from "../lib/voice-transcription";
import { dialectWords } from "../lib/voice-dialect";
import { type Dictation, dictationOf, LIVE_DICTATION_MODEL, liveDictationEnabled, startDictation } from "../lib/live-dictation";
import { accountMediaLimits, mediaLeft, voiceSavingsEnabled, withinMediaQuota } from "../lib/media-usage";
import { currentVoice, MAIN_VOICE, voiceProfile, voiceProfilesEnabled } from "../lib/voices";
import { PIPER_TTS_MAX_CHARS, speechEngine, speechMaxChars, synthesizeSpeech } from "../lib/voice-speech";
import {
  AUTH_RATE_LIMIT_SCOPE,
  consumeRateLimit,
  normalizeClientIp,
} from "../lib/auth-rate-limiter";
import {
  GUEST_MARKET_COOKIE,
  marketStarted,
  publicMarkets,
  guestDefaultIsOwnerSet,
  isMarketAvailable,
  marketFor,
} from "../lib/markets";
import {
  categoryAliasWords,
  publishedListingCities,
  searchMarketplaceListings,
} from "../lib/marketplace-listings";
import {
  categorySchema,
  listMarketplaceCategories,
} from "../lib/marketplace-categories";
import { findCardAddReceipt } from "../lib/marketplace-cart";
import { taskPlanNotice } from "../ai/task-plan";
import { GUEST_ACCOUNT_NOTE, GUEST_ADVERTISE_NOTE, guestAdvertiseAsk, GUEST_DELIVERY_NOTE, GUEST_JOB_NOTE, GUEST_SELL_NOTE, GUEST_WHOLESALE_NOTE, guestAccountAsk, guestDeliveryAsk, guestJobAsk, guestJourneyAnswer, guestPlansAsk, guestPlansText, guestWholesaleAsk } from "../lib/guest-asks";
import { executeAiConversationTurn } from "../ai/conversation-runtime";
import { claimsCompletedAction, claimsUsersCompletedAction, enforceModelAuthority, MODEL_CLAIM_WITHHELD, receiptIdsOf, receiptsForTurn, receiptViews, receiptViewsByIds } from "../ai/action-receipts";
import { runInTurn } from "../ai/turn-context";
import { logger } from "../lib/logger";
import { callLedgerFields, startCallLedger, turnCost } from "../ai/call-ledger";
import { cachedGuestAnswer, guestAnswerKey, keepGuestAnswer } from "../ai/guest-answer-cache";
import { noteOpsSignal } from "../lib/ops-watch";
import { withTurnReadMemo } from "../lib/turn-read-memo";
import {
  LISTING_PHOTO_UNCERTAINTIES,
  type ListingPhotoSuggestionProvider,
} from "../ai/listing-photo-intelligence";
import {
  type ListingPhotoVisionCapability,
  unavailableListingPhotoVisionCapability,
} from "../ai/groq-listing-photo-provider";
import {
  connectWorkflowCardEnabled,
  executeRegisteredTool,
  ToolRejectedError,
} from "../ai/tool-registry";
import { validateListingPhotoPathsForOwner } from "../lib/listing-photos";
import { SEARCH_WEB_TOOL } from "../ai/web-research";
import { commerceStateExpiry, refreshCommercePayload } from "../ai/commerce-turn";
import { afterOrganicSearch } from "../lib/demand-rescue";
import { mintAttributionToken, recordConversationEngagement } from "../lib/promotion-attribution";
import type { EngagementKind } from "../lib/commercial-policy";
import type { ListingRecord } from "../lib/dinar-data";
import { redactListingContactPhone } from "../lib/listing-contact";
import {
  applyListingPreviewAction,
  parseStoredListingManagementPreviewStatus,
} from "../ai/seller-management";
import {
  decorateStoredResults,
  storedSponsoredIds,
} from "../lib/recommendations";

const router = Router();

function safeTurnFailureMetadata(error: unknown): Record<string, string | number> {
  if (error === null || typeof error !== "object")
    return { errorType: typeof error };

  const value = error as Record<string, unknown>;
  const metadata: Record<string, string | number> = {};
  if (
    error instanceof Error &&
    /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name)
  )
    metadata.errorType = error.name;
  if (
    value.cause instanceof Error &&
    /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(value.cause.name)
  )
    metadata.causeType = value.cause.name;
  if (value.cause !== null && typeof value.cause === "object") {
    const cause = value.cause as Record<string, unknown>;
    if (
      typeof cause.code === "string" &&
      /^[A-Za-z0-9_.:-]{1,80}$/.test(cause.code)
    )
      metadata.causeCode = cause.code;
    const causeStatus = cause.httpStatus ?? cause.status ?? cause.statusCode;
    if (
      typeof causeStatus === "number" &&
      Number.isInteger(causeStatus) &&
      causeStatus >= 100 &&
      causeStatus <= 599
    )
      metadata.causeStatus = causeStatus;
  }

  if (
    typeof value.code === "string" &&
    /^[A-Za-z0-9_.:-]{1,80}$/.test(value.code)
  )
    metadata.errorCode = value.code;

  const upstreamStatus = value.httpStatus ?? value.status ?? value.statusCode;
  if (
    typeof upstreamStatus === "number" &&
    Number.isInteger(upstreamStatus) &&
    upstreamStatus >= 100 &&
    upstreamStatus <= 599
  )
    metadata.upstreamStatus = upstreamStatus;

  if (
    typeof value.provider === "string" &&
    /^(GROQ|OPENAI|OPENROUTER)$/.test(value.provider)
  )
    metadata.provider = value.provider;

  for (const key of ["requestedModel", "actualModel"] as const) {
    const model = value[key];
    if (typeof model === "string" && /^[A-Za-z0-9._:/-]{1,120}$/.test(model))
      metadata[key] = model;
  }

  if (error instanceof Error && typeof error.stack === "string") {
    const projectFrame = error.stack
      .split("\n")
      .slice(1)
      .map((frame) =>
        frame.match(/artifacts\/api-server\/src\/([\w./-]+):(\d+):\d+/),
      )
      .find((match) => match !== null);
    if (projectFrame)
      metadata.errorLocation = `${projectFrame[1]}:${projectFrame[2]}`;
  }

  return metadata;
}

// Keys location retry digests to this process: a stored digest cannot be brute-forced
// back to coordinates, and a retry after a restart simply asks for a fresh share.
const LOCATION_DIGEST_KEY = randomBytes(32);
const enabled = () =>
  process.env.NODE_ENV !== "production" || process.env.DINAR_AI_CHAT === "true";
const SearchStateSchema = SearchStateInput;
const Presentation = z.enum(["RESULTS", "DETAILS"]);
const PhotoSuggestionSchema = z.object({
  field: z.string().min(1).max(80),
  value: z.union([z.string().max(500), z.number().finite()]),
  confidence: z.number().min(0).max(1),
  imageObjectPath: z.string().min(1).max(500),
}).strict();
const StoredBlockPayload = z
  .object({
    resultSetId: z.string().uuid(),
    resourceIds: z.array(z.string().min(1).max(200)).max(24),
    searchState: SearchStateSchema.optional(),
    presentation: Presentation.optional(),
    composition: ResultCompositionSchema.optional(),
  })
  .strict();
function storableDealCard(card: unknown) {
  const orderId = (card as { orderId?: unknown } | null)?.orderId;
  return { kind: "DEAL_CARD", orderId: typeof orderId === "string" ? orderId : null };
}

const SurfaceBlock = z.object({
  type: z.literal("SURFACE"),
  version: z.literal(1),
  payload: z.object({
    resultSetId: z.string(),
    resourceIds: z.array(z.string()).optional(),
    resourceId: z.string().optional(),
    sellerContactRequested: z.boolean().optional(),
    hideMap: z.boolean().optional(),
      managementPreview: z
        .object({
          previewId: z.string().uuid(),
          action: z.enum(["UPDATE", "PAUSE", "RESUME", "ARCHIVE"]),
          listingId: z.string().min(1),
          listingTitle: z.string().min(1),
          fieldLabel: z.string().min(1),
          beforeValue: z.string(),
          afterValue: z.string(),
          status: z.enum(["PENDING", "CONFIRMED", "CANCELLED", "EXPIRED"]),
          offer: z.object({ durationMs: z.number().int().positive(), note: z.string().max(300).optional() }).strict().optional(),
        })
        .strict()
        .optional(),
    draft: ConversationDraft.optional(),
    draftStep: z.string().optional(),
    // «إلغاء المسودة»: the draft this cancelled card closed (draft-actions conversationDrafts).
    cancelledDraftId: z.string().max(80).optional(),
    draftReview: z.record(z.string(), z.unknown()).optional(),
    quotaOffer: z.object({ offers: z.array(z.record(z.string(), z.unknown())).max(3), upgrades: z.array(z.string().max(20)).max(2) }).strict().optional(),
    // Multi-product sale (listing-draft.ts splitMultiProductSale): server state for «المنتج التالي».
    saleBatch: z
      .object({
        batchId: z.string().uuid(),
        items: z.array(z.object({ key: z.number().int().min(0).max(9), text: z.string().max(2000), images: z.array(z.string().max(400)).max(1) }).strict()).min(2).max(10),
        photosPaired: z.boolean(),
        unpairedPhotos: z.number().int().min(0).max(20),
      })
      .strict()
      .optional(),
    saleBatchItem: z.object({ batchId: z.string().uuid(), key: z.number().int().min(0).max(9) }).strict().optional(),
    cardPresentation: CardPresentationSchema.optional(),
    sellerInsight: z.record(z.string(), z.unknown()).optional(),
    universalCards: UniversalCardsPayloadSchema.optional(),
    // Buy window (DINAR_CONNECT_BUY_WINDOW): the chat may offer a one-tap basket for unverified stores.
    publicBasket: z.literal(true).optional(),
    // Connect pick (DINAR_CONNECT_PICK): each card offers «اختر هذا», sent as «اختر رقم N».
    connectPick: z.literal(true).optional(),
    // Store card (DINAR_CONNECT_STORE_CARD): «اشترِ من الموقع» sends «اشترِ من الموقع رقم N»; the answer is the store's own card.
    connectStoreCard: z.literal(true).optional(),
    connectStoreView: z.literal(true).optional(),
    // Business AI: one connected-store tool use (read data is untrusted; a write is a confirmation card).
    connectToolResult: z.record(z.string(), z.unknown()).optional(),
    connectWorkflow: z.record(z.string(), z.unknown()).optional(),
    // Phase 2: server-composed figures in the model's chosen form; re-validated on every read.
    displaySurface: ComposedSurfaceSchema.optional(),
    comparison: z.record(z.string(), z.unknown()).optional(),
    purchaseReview: z.record(z.string(), z.unknown()).optional(),
    // AI-F02: capability reads and prepare reviews; every list is server-built and party-scoped.
    inventory: z.array(z.record(z.string(), z.unknown())).max(12).optional(),
    inquiries: z.array(z.record(z.string(), z.unknown())).max(20).optional(),
    orders: z.array(z.record(z.string(), z.unknown())).max(20).optional(),
    cart: z.array(z.record(z.string(), z.unknown())).max(24).optional(),
    checkout: z.record(z.string(), z.unknown()).optional(),
    fulfillment: z.record(z.string(), z.unknown()).optional(),
    preparedAction: z
      .object({
        actionId: z.string(),
        action: z.string(),
        targetResource: z.string(),
      })
      .optional(),
    preparedDraft: z.object({ draftId: z.string().optional() }).optional(),
    commerce: z.record(z.string(), z.unknown()).optional(),
    tutorial: TutorialPayloadSchema.optional(),
    photoSuggestionStatus: z.enum([
      "UNAVAILABLE",
      "FAILED",
      "NO_SUGGESTIONS",
      "SUGGESTIONS",
    ]).optional(),
    photoSuggestions: z.array(PhotoSuggestionSchema).max(12).optional(),
    photoSuggestionUncertainties: z
      .array(z.enum(LISTING_PHOTO_UNCERTAINTIES))
      .max(LISTING_PHOTO_UNCERTAINTIES.length)
      .optional(),
    employment: z.record(z.string(), z.unknown()).optional(),
    delivery: z.record(z.string(), z.unknown()).optional(),
    // Payment agreement deal card: stored as { kind, orderId } only and rebuilt per reader.
    dealCard: z.record(z.string(), z.unknown()).optional(),
    merchantPolicy: z.record(z.string(), z.unknown()).optional(),
    promotion: z.record(z.string(), z.unknown()).optional(),
    // Jassim Ads: the conversational campaign card (draft, price from the catalog, honesty state).
    adsCampaign: z.record(z.string(), z.unknown()).optional(),
    adsCard: z.record(z.string(), z.unknown()).optional(),
    driver: z.record(z.string(), z.unknown()).optional(),
    provider: z.record(z.string(), z.unknown()).optional(),
    advice: z.record(z.string(), z.unknown()).optional(),
    policyReview: z.object({
      view: z.enum(["REVIEW", "ACCEPTED", "DECLINED", "CURRENT"]),
      reviewId: z.string().uuid().optional(),
      policies: z.array(z.object({
        key: z.string().max(60), version: z.string().max(40), title: z.string().max(120), effectiveDate: z.string().max(20),
        path: z.string().regex(/^\/policies\/[a-z0-9-]{1,60}$/u), legalReviewPending: z.boolean(), accepted: z.boolean(),
      }).strict()).max(12),
      optionalConsentsUnaffected: z.literal(true),
    }).strict().optional(),
    memory: z.object({ view: z.enum(["MY_INTERESTS", "MEMORY_SUMMARY", "MEMORY_CONFIRMATION", "MEMORY_UPDATED"]), groups: z.array(z.object({ label: z.string().max(80), items: z.array(z.object({ topic: z.string().max(80), label: z.string().max(120), reason: z.string().max(160) })).max(12) })).max(6) }).optional(),
    negotiation: z.record(z.string(), z.unknown()).optional(),
    inquiry: z.record(z.string(), z.unknown()).optional(),
    control: ProductControlPayload.optional(),
    business: z.record(z.string(), z.unknown()).optional(),
    relatesToAction: z.string().uuid().optional(),
    listings: z.array(z.record(z.string(), z.unknown())),
    surface: conversationSurfaceTokenSchema,
    card: CardEnvelopeSchema.optional(),
    // PDF-to-Product-Catalog: the CATALOG_IMPORT card reads this import live (owner-only route).
    importId: z.string().uuid().optional(),
  }),
});
const ListingBlock = z.object({
  type: z.literal("LISTING_RESULTS"),
  version: z.literal(1),
  payload: z.object({
    resultSetId: z.string().uuid(),
    resourceIds: z.array(z.string().min(1).max(200)).max(24).optional(),
    searchState: SearchStateSchema.optional(),
    presentation: Presentation.optional(),
    composition: ResultCompositionSchema.optional(),
    listings: z.array(z.record(z.string(), z.unknown())),
    card: CardEnvelopeSchema.optional(),
  }),
});
const GuestAiPreviewResponse = z
  .object({
    body: z.string().max(7000),
    blocks: z
      .array(
        z
          .object({
            type: z.enum(["LISTING_RESULTS", "SURFACE"]),
            version: z.literal(1),
            payload: z.record(z.string(), z.unknown()),
          })
          .strict(),
      )
      .max(24),
    requiresAuth: z.boolean().optional(),
    query: z.string().max(200).optional(),
    searchState: SearchStateSchema.optional(),
  })
  .strict();
const fail = (status: number, message: string) =>
  Object.assign(new Error(message), { status });

function recommendationText(query: Record<string, unknown>, count: number) {
  const stored = query.recommendation as { anchorTitle?: unknown; cheaper?: unknown };
  const anchor = typeof stored.anchorTitle === "string" ? `«${stored.anchorTitle}»` : "";
  const location = query.nearbyUnavailable
    ? " لا أستخدم موقعك؛ اختر عرضًا أو مدينة لأقترح ما هو قريب منها."
    : "";
  if (!count)
    return `${anchor ? `لم أجد بدائل مناسبة لـ${anchor}` : "لم أجد اقتراحات مناسبة"}${stored.cheaper ? " بسعر أقل" : ""} في عروض جاسم الحالية.${location}`;
  return `${anchor ? `اقتراحات مشابهة لـ${anchor}` : "اقتراحات من عروض جاسم"}${stored.cheaper ? " بسعر أقل" : ""} (${count}). سبب كل اقتراح ظاهر على بطاقته، والعروض الممولة تحمل شارة «إعلان ممول».${location}`;
}
const NEW_CONVERSATION_TITLE = "محادثة جديدة";

function requestData<T extends z.ZodTypeAny>(
  schema: T,
  value: unknown,
): z.output<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw fail(400, "بيانات الطلب غير صالحة");
  return parsed.data;
}

const LAST_EVENTS = new Set(["complete", "result", "error"]);
function send(res: any, value: unknown) {
  // The page ignores an event it does not know; only the live journeys read this one.
  const cost = LAST_EVENTS.has((value as { type?: string }).type ?? "") ? turnCost() : undefined;
  if (cost) res.write(`data: ${JSON.stringify({ type: "cost", ...cost })}\n\n`);
  res.write(`data: ${JSON.stringify(value)}\n\n`);
}

function conversationView(row: typeof conversations.$inferSelect) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    marketId: row.marketId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** C2: the stored version of a task named by a turn's own task snapshot. */
function storedTaskSeq(query: unknown, taskId: string): number | undefined {
  const state = parseTaskSession((query as { taskSession?: unknown } | null)?.taskSession);
  return state?.tasks.find((task) => task.taskId === taskId)?.updatedAtSeq;
}
/** C2: how many seller draft cards the conversation already holds. */
async function draftCardCount(conversationId: string): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(aiUiBlocks)
    .where(and(eq(aiUiBlocks.conversationId, conversationId), eq(aiUiBlocks.blockType, "SURFACE"), sql`${aiUiBlocks.payload}->>'surface' = 'SELL'`));
  return row?.n ?? 0;
}

async function ownedConversation(req: any, id: string) {
  const [row] = await db
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.id, id),
        eq(conversations.ownerUserId, req.actor!.id),
        eq(conversations.kind, "AI"),
      ),
    );
  if (!row) throw fail(404, "المحادثة غير موجودة");
  // The conversation's original market is its isolated tool context. A user may still
  // continue ordinary chat after changing markets; its marketplace actions never drift
  // into another market's result sets.
  const market = await marketFor({ actor: { activeMarketId: row.marketId } });
  return { conversation: row, market };
}

async function freshBlocksForConversation(
  conversationId: string,
  market: Awaited<ReturnType<typeof marketFor>>,
  rows: (typeof aiUiBlocks.$inferSelect)[],
  actorId: string,
) {
  const surfaceBlocks = rows.flatMap((row) => {
    const parsed = SurfaceBlock.safeParse({
      type: row.blockType,
      version: row.version,
      payload: row.payload,
    });
    return parsed.success
      ? [{ messageId: row.messageId, createdAt: row.createdAt, block: parsed.data }]
      : [];
  });
  const surfaceMap = new Map<string, any[]>();
  for (const item of surfaceBlocks)
    surfaceMap.set(item.messageId, [
      ...(surfaceMap.get(item.messageId) ?? []),
      item.block,
    ]);
  // Employment blocks re-validate against live state: hidden profiles, unavailable
  // jobs and settled pending actions are never shown as they were.
  const employmentBlocks = surfaceBlocks.filter((item) => item.block.payload.employment);
  if (employmentBlocks.length) {
    const sets = await db
      .select({ id: aiResultSets.id, query: aiResultSets.query })
      .from(aiResultSets)
      .where(
        and(
          eq(aiResultSets.conversationId, conversationId),
          eq(aiResultSets.marketId, market.id),
          inArray(aiResultSets.id, employmentBlocks.map((item) => item.block.payload.resultSetId)),
        ),
      );
    const queries = new Map(sets.map((set) => [set.id, set.query]));
    for (const item of employmentBlocks) {
      const refreshed = await refreshEmploymentPayload(item.block.payload as Record<string, unknown>, {
        actorId,
        market,
        query: queries.get(item.block.payload.resultSetId),
      });
      item.block.payload.employment = refreshed.employment as Record<string, unknown>;
    }
  }
  // Delivery blocks are rebuilt from their state row and live order authorization;
  // stored copies never hold coordinates or address text.
  const deliveryBlocks = surfaceBlocks.filter((item) => item.block.payload.delivery);
  if (deliveryBlocks.length) {
    const sets = await db
      .select({ id: aiResultSets.id, query: aiResultSets.query, expiresAt: aiResultSets.expiresAt })
      .from(aiResultSets)
      .where(
        and(
          eq(aiResultSets.conversationId, conversationId),
          eq(aiResultSets.marketId, market.id),
          inArray(aiResultSets.id, deliveryBlocks.map((item) => item.block.payload.resultSetId)),
        ),
      );
    const byId = new Map(sets.map((set) => [set.id, set]));
    for (const item of deliveryBlocks) {
      const set = byId.get(item.block.payload.resultSetId);
      item.block.payload.delivery = await refreshDeliveryPayload(item.block.payload as Record<string, unknown>, {
        actorId,
        market,
        query: set?.query,
        expiresAt: set?.expiresAt,
      });
    }
  }
  // Merchant policy reviews show the proposal's current status (confirmed, cancelled, pending).
  for (const item of surfaceBlocks.filter((entry) => entry.block.payload.merchantPolicy))
    // G-12: with the kill switch off, an old policy card is hidden rather than implying enforcement.
    item.block.payload.merchantPolicy = merchantPoliciesEnabled()
      ? await refreshMerchantPolicyPayload(item.block.payload.merchantPolicy as Record<string, unknown>, actorId)
      : { unavailable: true };
  // Deal cards are rebuilt for this reader from the agreement; a non-party sees nothing.
  // G-13: with PDF catalog import off, an earlier import card is not offered (its routes are 404).
  if (!catalogImportEnabled())
    for (const item of surfaceBlocks.filter((entry) => entry.block.payload.surface === "CATALOG_IMPORT")) delete item.block.payload.importId;
  const dealBlocks = surfaceBlocks.filter((item) => item.block.payload.dealCard);
  for (const item of dealBlocks) {
    const orderId = (item.block.payload.dealCard as { orderId?: unknown }).orderId;
    item.block.payload.dealCard = typeof orderId === "string" && (dealPaymentsEnabled() || dealTermsEnabled())
      ? await dealCardFor({ actorId, orderId, market }).catch(() => ({ kind: "DEAL_CARD", orderId, unavailable: true }))
      : { kind: "DEAL_CARD", unavailable: true };
  }
  // Driver blocks show the profile, review and assignment state as they are now (Block F4).
  const driverBlocks = surfaceBlocks.filter((item) => item.block.payload.driver);
  if (driverBlocks.length && actorId) {
    const sets = await db
      .select()
      .from(aiResultSets)
      .where(
        and(
          eq(aiResultSets.conversationId, conversationId),
          eq(aiResultSets.marketId, market.id),
          inArray(aiResultSets.id, driverBlocks.map((item) => item.block.payload.resultSetId)),
        ),
      );
    const byId = new Map(sets.map((set) => [set.id, set]));
    for (const item of driverBlocks) {
      const set = byId.get(item.block.payload.resultSetId);
      item.block.payload.driver = await refreshDriverPayload(item.block.payload as Record<string, unknown>, {
        actorId,
        market,
        query: set?.query,
        expiresAt: set?.expiresAt,
      });
    }
  }
  // D3-A business cards are rebuilt from the owner's live rows; a business that is no longer
  // theirs (or no longer exists in this market) is dropped rather than shown stale.
  const businessBlocks = surfaceBlocks.filter((item) => item.block.payload.business);
  for (const item of businessBlocks) {
    const refreshed = await refreshBusinessPayload(
      item.block.payload.business as unknown as BusinessPayload,
      conversationId,
      actorId,
      market,
    );
    if (refreshed) item.block.payload.business = refreshed as Record<string, unknown>;
    else item.block.payload.business = undefined;
  }
  // Promotion blocks are rebuilt from their state row and live campaign/listing state.
  const promotionBlocks = surfaceBlocks.filter((item) => item.block.payload.promotion);
  if (promotionBlocks.length) {
    const sets = await db
      .select()
      .from(aiResultSets)
      .where(
        and(
          eq(aiResultSets.conversationId, conversationId),
          eq(aiResultSets.marketId, market.id),
          inArray(aiResultSets.id, promotionBlocks.map((item) => item.block.payload.resultSetId)),
        ),
      );
    const byId = new Map(sets.map((set) => [set.id, set]));
    for (const item of promotionBlocks) {
      const set = byId.get(item.block.payload.resultSetId);
      item.block.payload.promotion = await refreshPromotionPayload(item.block.payload as Record<string, unknown>, {
        actorId,
        market,
        query: set?.query,
        resourceIds: set?.resourceIds,
        expiresAt: set?.expiresAt,
      });
    }
  }
  // Jassim Ads cards stored in ai_result_sets: refresh viewer preferences from live account rows.
  const adsBlocks = surfaceBlocks.filter((item) => item.block.payload.adsCard || item.block.payload.adsCampaign);
  if (adsBlocks.length) {
    const sets = await db
      .select()
      .from(aiResultSets)
      .where(
        and(
          eq(aiResultSets.conversationId, conversationId),
          eq(aiResultSets.marketId, market.id),
          inArray(aiResultSets.id, adsBlocks.map((item) => item.block.payload.resultSetId)),
        ),
      );
    const byId = new Map(sets.map((set) => [set.id, set]));
    for (const item of adsBlocks) {
      const q = (byId.get(item.block.payload.resultSetId)?.query ?? null) as { kind?: string; ownerId?: string } | null;
      if (q?.kind === "ADS_PREFERENCES" && q.ownerId === actorId) {
        const { preferenceCardFor } = await import("../lib/ad-preferences-store");
        item.block.payload.adsCard = (await preferenceCardFor(actorId, market.id)) as unknown as Record<string, unknown>;
      }
    }
  }
  // Commercial blocks (balance, reviews, campaigns, Market Pulse) are rebuilt from live state.
  const commerceBlocks = surfaceBlocks.filter((item) => item.block.payload.commerce);
  if (commerceBlocks.length) {
    const sets = await db
      .select()
      .from(aiResultSets)
      .where(and(eq(aiResultSets.conversationId, conversationId), eq(aiResultSets.marketId, market.id), inArray(aiResultSets.id, commerceBlocks.map((item) => item.block.payload.resultSetId))));
    const byId = new Map(sets.map((set) => [set.id, set]));
    for (const item of commerceBlocks) {
      const set = byId.get(item.block.payload.resultSetId);
      item.block.payload.commerce = await refreshCommercePayload(item.block.payload as Record<string, unknown>, {
        actorId,
        market,
        query: set?.query,
        resourceIds: set?.resourceIds,
        expiresAt: set?.expiresAt,
      });
    }
  }
  // Negotiation views are rebuilt from the negotiation authority for this party only.
  const negotiationBlocks = surfaceBlocks.filter((item) => item.block.payload.negotiation);
  for (const item of negotiationBlocks)
    item.block.payload.negotiation = await refreshNegotiationPayload(item.block.payload.negotiation as Record<string, unknown>, actorId);
  // Inquiry views are rebuilt from the inquiry authority for this party only; opening an
  // incoming message or a thread status is the recipient's read receipt.
  const inquiryBlocks = surfaceBlocks.filter((item) => item.block.payload.inquiry);
  for (const item of inquiryBlocks)
    item.block.payload.inquiry = await refreshInquiryPayload(item.block.payload.inquiry as Record<string, unknown>, actorId, market);
  // Product-control cards show the device's acknowledgement or their pending action's status.
  for (const item of surfaceBlocks.filter((entry) => entry.block.payload.control)) {
    const control = await refreshControlPayload(item.block.payload.control, item.block.payload.resultSetId, conversationId);
    if (control) item.block.payload.control = control;
    else delete item.block.payload.control;
  }
  // Purchase reviews show the current status of their F0 pending action.
  const purchaseBlocks = surfaceBlocks.filter((item) => item.block.payload.purchaseReview);
  if (purchaseBlocks.length) {
    const sets = await db
      .select()
      .from(aiResultSets)
      .where(and(eq(aiResultSets.conversationId, conversationId), inArray(aiResultSets.id, purchaseBlocks.map((item) => item.block.payload.resultSetId))));
    const byId = new Map(sets.map((set) => [set.id, set]));
    for (const item of purchaseBlocks) {
      const set = byId.get(item.block.payload.resultSetId);
      // B1: a review the conversation has moved past is shown as expired, under the same rule
      // its confirmation applies (pendingActionLapsed), so the card never offers a dead button.
      const lapsed = set && (set.query as { status?: unknown } | null)?.status === "PENDING" && await pendingActionLapsed(set);
      item.block.payload.purchaseReview = await refreshPurchaseReview(item.block.payload.purchaseReview!, set?.query, lapsed ? new Date(0) : set?.expiresAt);
    }
  }
  const previewBlocks = surfaceBlocks.filter(
    (item) => item.block.payload.managementPreview,
  );
  if (previewBlocks.length) {
    const previewIds = previewBlocks.map(
      (item) => item.block.payload.managementPreview!.previewId,
    );
    const previewSets = await db
      .select({ id: aiResultSets.id, query: aiResultSets.query })
      .from(aiResultSets)
      .where(
        and(
          eq(aiResultSets.conversationId, conversationId),
          eq(aiResultSets.marketId, market.id),
          inArray(aiResultSets.id, previewIds),
        ),
      );
    const statusById = new Map(
      previewSets.flatMap((set) => {
        const status = parseStoredListingManagementPreviewStatus(set.query);
        return status ? [[set.id, status] as const] : [];
      }),
    );
    for (const item of previewBlocks) {
      const preview = item.block.payload.managementPreview!;
      const status = statusById.get(preview.previewId);
      if (status) preview.status = status;
    }
  }
  // The card envelope is recomputed from the refreshed records, never replayed from the stored
  // copy: a confirmed, cancelled or expired review changes the card on the next read.
  const cardSetIds = [...new Set(surfaceBlocks.map((item) => item.block.payload.resultSetId))];
  const cardExpiry = new Map<string, Date | null>();
  if (cardSetIds.length) {
    const cardSets = await db
      .select({ id: aiResultSets.id, expiresAt: aiResultSets.expiresAt })
      .from(aiResultSets)
      .where(
        and(
          eq(aiResultSets.conversationId, conversationId),
          inArray(aiResultSets.id, cardSetIds),
        ),
      );
    for (const set of cardSets) cardExpiry.set(set.id, set.expiresAt);
  }
  // C2: a card keeps its task and the version it was built from across reloads; an older draft
  // card shows an older version, so acting on it is refused as stale.
  const draftSeq = new Map(
    surfaceBlocks.filter((item) => item.block.payload.surface === "SELL")
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((item, index) => [item, index + 1] as const),
  );
  for (const item of surfaceBlocks) {
    const stored = (item.block.payload as { card?: { taskId?: unknown; taskSeq?: unknown } }).card;
    const version = draftSeq.has(item)
      ? { taskId: draftTaskId(conversationId), taskSeq: draftSeq.get(item)! }
      : typeof stored?.taskId === "string"
        ? { taskId: stored.taskId, ...(typeof stored.taskSeq === "number" ? { taskSeq: stored.taskSeq } : {}) }
        : {};
    item.block.payload.card = buildCardEnvelope({
      conversationId,
      marketId: market.id,
      currency: market.currencyCode,
      token: item.block.payload.surface,
      resultSetId: item.block.payload.resultSetId,
      ...version,
      payload: item.block.payload as unknown as Record<string, unknown>,
      sourceTimestamp: item.createdAt,
      expiresAt: cardExpiry.get(item.block.payload.resultSetId),
      // History shows the payload stored when the card was built; it is a snapshot from then, and
      // STALE once its result set has expired.
      data: { freshness: "SNAPSHOT", retrievedAt: item.createdAt, checkedAt: new Date() },
    }) ?? undefined;
  }
  const parsedBlocks = rows.flatMap((row) => {
    const payload = StoredBlockPayload.safeParse(row.payload);
    if (
      !payload.success ||
      row.blockType !== "LISTING_RESULTS" ||
      row.version !== 1
    )
      return [];
    return [{ row, payload: payload.data }];
  });
  const resultSetIds = [
    ...new Set(parsedBlocks.map(({ payload }) => payload.resultSetId)),
  ];
  if (resultSetIds.length) {
    const resultSets = await db
      .select()
      .from(aiResultSets)
      .where(
        and(
          eq(aiResultSets.conversationId, conversationId),
          eq(aiResultSets.marketId, market.id),
          inArray(aiResultSets.id, resultSetIds),
        ),
      );
    const setsById = new Map(
      resultSets.map((resultSet) => [resultSet.id, resultSet]),
    );

    for (const { row, payload } of parsedBlocks) {
      const resultSet = setsById.get(payload.resultSetId);
      if (
        !resultSet ||
        (resultSet.expiresAt && resultSet.expiresAt.getTime() <= Date.now()) ||
        payload.resourceIds.some((id) => !resultSet.resourceIds.includes(id))
      )
        continue;

      // A stored empty result is a real empty state; a non-empty one whose listings all
      // disappeared since is dropped rather than shown as a misleading empty search.
      const listings = payload.resourceIds.length
        ? await decoratePaidCards(
            decorateStoredResults(
              await searchMarketplaceListings(market, {
                search: "",
                allowedIds: payload.resourceIds,
                sponsoredIds: storedSponsoredIds(resultSet.query),
                viewerId: actorId,
                limit: 24,
              }),
              resultSet.query,
            ),
            resultSet.query,
            { actorId, marketId: market.id, resultSetId: resultSet.id },
          )
        : [];
      if (payload.resourceIds.length && !listings.length) continue;
      const block = ListingBlock.parse({
        type: row.blockType,
        version: row.version,
        payload: {
          resultSetId: payload.resultSetId,
          resourceIds: listings.map((listing) => listing.id),
          searchState: payload.searchState,
          ...(payload.presentation ? { presentation: payload.presentation } : {}),
          // Restored with the block; a highlight survives only if that listing is still live.
          ...(payload.composition
            ? {
                composition: payload.composition.highlightId && !listings.some((listing) => listing.id === payload.composition!.highlightId)
                  ? { source: payload.composition.source, layout: payload.composition.layout }
                  : payload.composition,
              }
            : {}),
          listings,
          card: buildCardEnvelope({
            conversationId,
            marketId: market.id,
            currency: market.currencyCode,
            presentation: payload.presentation,
            resultSetId: payload.resultSetId,
            payload: {
              resourceIds: listings.map((listing) => listing.id),
              ...(payload.presentation ? { presentation: payload.presentation } : {}),
              ...(payload.searchState ? { searchState: payload.searchState } : {}),
            },
            sourceTimestamp: row.createdAt,
            expiresAt: resultSet.expiresAt,
            // The listings above were just re-read from the marketplace (searchMarketplaceListings).
            data: { freshness: "LIVE", retrievedAt: new Date(), checkedAt: new Date() },
          }) ?? undefined,
        },
      });
      const current = surfaceMap.get(row.messageId) ?? [];
      current.push(block);
      surfaceMap.set(row.messageId, current);
    }
  }
  return surfaceMap;
}

/**
 * Paid cards carry their VIP tier and an opaque, signed attribution token bound to this
 * viewer, market and result set. The campaign behind a slot is server state only.
 */
async function decoratePaidCards(
  listings: ListingRecord[],
  query: unknown,
  context: { actorId?: string; marketId: string; resultSetId: string },
): Promise<ListingRecord[]> {
  const stored = ((query as { sponsoredCampaigns?: unknown } | null)?.sponsoredCampaigns ?? {}) as Record<string, { promotionId?: unknown; placement?: unknown }>;
  // Photo-search labels are server state of this result set, restored with it on every read.
  const visualMatches = ((query as { visualMatches?: unknown } | null)?.visualMatches ?? {}) as Record<string, unknown>;
  return Promise.all(
    listings.map(async (raw) => {
      const match = visualMatches[raw.id];
      const listing: ListingRecord = match === "EXACT" || match === "PROBABLE" || match === "SIMILAR" ? { ...raw, visualMatch: match as ListingRecord["visualMatch"] } : raw;
      if (!listing.isSponsored) return listing;
      const promotionId = typeof stored[listing.id]?.promotionId === "string" ? String(stored[listing.id]!.promotionId) : listing.sponsoredCampaignId;
      const placement = typeof stored[listing.id]?.placement === "string" ? String(stored[listing.id]!.placement) : listing.sponsoredPlacement;
      const decorated: ListingRecord = { ...listing, sponsoredTier: placement === "VIP" ? "VIP" : "STANDARD" };
      if (promotionId && placement && context.actorId)
        decorated.sponsoredToken = await mintAttributionToken({ promotionId, listingId: listing.id, placement, resultSetId: context.resultSetId, marketId: context.marketId, viewerUserId: context.actorId });
      return decorated;
    }),
  );
}

async function attributeEngagement(req: any, conversationId: string, market: Awaited<ReturnType<typeof marketFor>>, listingIds: string[], kind: EngagementKind) {
  if (!req.actor?.id || !listingIds.length) return;
  try {
    await recordConversationEngagement({ conversationId, market, viewerUserId: req.actor.id, listingIds, kind });
  } catch (error) {
    req.log.warn({ event: "engagement_attribution_failed", kind, err: error instanceof Error ? error.message : "unknown" }, "engagement attribution skipped");
  }
}

/**
 * The first words of a visitor's answer turn the reply into an event stream; whatever the route then
 * answers (the reply, a refusal, an error) is its last event. Before the first word it stays plain JSON.
 */
function guestDraftSink(res: any): (text: string) => void {
  const sendDraft = replyDraftSender((event) => send(res, event));
  let open = false;
  return (text) => {
    if (res.writableEnded || res.destroyed) return;
    if (!open) {
      open = true;
      res.set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
      res.flushHeaders();
      res.json = (result: unknown) => {
        send(res, { type: "result", status: res.statusCode, result });
        return res.end();
      };
    }
    sendDraft(text);
  };
}

function sendGuestPreview(res: any, value: unknown) {
  const reply = value as { requiresAuth?: boolean; blocks?: { type?: string; payload?: { surface?: string; listings?: unknown[] } }[] };
  const block = reply.blocks?.[0];
  logger.info({
    event: "dinar_ai_turn", audience: "GUEST", status: "completed", replyKind: block?.payload?.surface ?? block?.type ?? "TEXT", resultCount: block?.payload?.listings?.length ?? 0,
    ...(reply.requiresAuth ? { requiresAuth: true } : {}), ...(res.locals?.guestAnswerReused ? { answerReused: true } : {}), ...callLedgerFields(),
  }, "JassimAI visitor turn completed");
  const cost = res.headersSent ? undefined : turnCost();
  if (cost) res.setHeader("X-Jassim-Cost", JSON.stringify(cost));
  return res.json(GuestAiPreviewResponse.parse(value));
}

const OPEN_GUEST_SELLER_QUESTION =
  /[؟?]|(?:^|\s)(?:شو|وش|ايش|شنو|ماذا|كيف|ليش|لماذا|هل|what|which|why|how|where|when)(?=\s|$)/iu;
const GUEST_SELLER_INTENT =
  /(?:\b(?:sell|selling|list|listing|post|advertise)\b|للبيع|ابيع|بيع|اعرض|انشر)/iu;
const GUEST_SELL_REQUEST =
  /(?:\b(?:sell(?:ing)?|advertis(?:e|ing)|post(?:ing)?)\b|\blist(?:ing)?\s+(?:my|a|an|this|the)\b|للبيع|ابيع|بيع|اعرض|انشر)/iu;
const GUEST_BUY_INTENT =
  /(?:^|\s)(?:ابي|ابغى|اريد|بدي|احتاج)\s*(?:ان\s*)?(?:اشتري|شراء|اطلب)|(?:^|\s)(?:اشتري|شراء|اطلب)(?=\s|$)/u;
const GUEST_NEGOTIATION_OFFER_INTENT =
  /^(?:اطلب|اطلب\s+لي)\s+(?:تسعير[هة]|(?:اخر|افضل)\s+سعر)(?:\s|$)|^(?:ارسل|ارسله|قدم)\s+(?:العرض|عرض|عرضي|عرضا)(?:\s|$)|(?:^|\s)(?:قله|قلها|قول\s+له|قول\s+لها)\s*(?:اعطيه|أعطيه|اعطيها|أعطيها|اعرض\s+عليه|أعرض\s+عليه)\s*\d+(?:[.,]\d+)?|(?:^|\s)(?:اعطيه|أعطيه|اعطيها|أعطيها)\s*\d+(?:[.,]\d+)?/u;
const GUEST_PRIVATE_SURFACES = new Set([
  "ORDERS",
  "ORDER",
  "ORDERS_LIST",
  "ORDER_SELECTOR",
  "ORDER_STATUS",
  "ORDER_TRACKING",
  "MY_LISTINGS",
  "DUES",
]);

function marketSelectionPreview(
  market: Awaited<ReturnType<typeof marketFor>>,
  unselected = false,
) {
  return {
    body: unselected
      ? "اختر سوقًا متاحًا للمتابعة."
      : `سوق ${market.countryNameAr} غير متاح حاليًا. اختر سوقًا متاحًا للمتابعة.`,
    blocks: [
      {
        type: "SURFACE" as const,
        version: 1 as const,
        payload: {
          resultSetId: randomUUID(),
          listings: [],
          surface: "MARKET_SELECTOR",
        },
      },
    ],
  };
}

/** The guest's allowance key: the server-issued guest id with guest policy v2, else the client address. */
function guestKeyFor(req: Request, res: Response): string {
  return guestPolicyV2() ? guestIdUsageKey(guestIdFor(req, res)) : guestUsageKey(normalizeClientIp(req.ip || req.socket.remoteAddress || ""));
}

/** Guest policy v2: one address may start a bounded number of guest model replies per UTC day. */
const guestClientIp = (req: Request) => normalizeClientIp(req.ip || req.socket.remoteAddress || "");

/** DINAR_SEARCH_BASIC_MODE (off by default): see searchInsteadOfRefusing in the guest preview. */
export const searchBasicModeEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_SEARCH_BASIC_MODE?.trim().toLowerCase() === "true";
/** Request verbs a sentence may open with; they never name the item («جيب لي…», «ساعدني أختار…»). */
const BASIC_MODE_LEAD_WORDS = /^(?:جيب|جيبلي|ساعدني|اختار|اختر|بدي|ابي|ابغى|اريد|لاقي|دور|دورلي|شوف|اعطيني|عطيني|ورني|وريني)$/u;
export const BASIC_MODE_NOTE = "انتهت ردودي الذكية لك اليوم، فبحثت في السوق بكلماتك. سجّل مجانًا لتحصل على ردود أكثر.\n\n";

export const GUEST_DAY_EXHAUSTED_MESSAGE =
  "انتهت ردودك المجانية لهذا اليوم. البحث في السوق وتصفح العروض والتواصل مع البائعين متاحة بلا حد، وتتجدد الردود غدًا. سجّل مجانًا لتحصل على ردود أكثر.";

function guestRefusalMessage(refusal: AiUsageRefusal): string {
  if (guestPolicyV2() && (refusal.reason === "USER_ALLOWANCE_EXHAUSTED" || refusal.reason === "TOKEN_ALLOWANCE_EXHAUSTED"))
    return GUEST_DAY_EXHAUSTED_MESSAGE;
  return usageLimitMessage(refusal, undefined, { plansConfigured: false, planHintAlreadyShown: true });
}

/** Guest policy v2: «بقي لك N ردود اليوم» once three or fewer remain. */
async function guestRemainingNote(owner: AiUsageOwner): Promise<string> {
  if (!guestPolicyV2()) return "";
  const summary = await aiUsageSummary(owner).catch(() => undefined);
  const remaining = summary?.resources.find((item) => item.resource === "TEXT_REQUEST")?.remaining;
  if (remaining === undefined || remaining > 3) return "";
  return remaining === 0
    ? "\n\nكان هذا آخر رد مجاني لك اليوم. سجّل مجانًا لتحصل على المزيد."
    : `\n\nبقي لك ${remaining === 1 ? "رد واحد" : remaining === 2 ? "ردّان" : "3 ردود"} اليوم. سجّل مجانًا لتحصل على المزيد.`;
}

function guestUsageMeasurement(outcome: Awaited<ReturnType<typeof executeGuestModelTurn>>): AiUsageMeasurement {
  if (!outcome) return { outcome: "CANCELLED", providerCalls: 0 };
  const call = outcome.modelCall;
  return {
    outcome: outcome.ok ? "SUCCESS" : outcome.reason === "TIMEOUT" ? "TIMEOUT" : outcome.reason === "MALFORMED" || outcome.reason === "UNKNOWN_ACTION" ? "INVALID_OUTPUT" : "PROVIDER_FAILED",
    // A gateway that could not be created made no provider call.
    providerCalls: call.providerCalls ?? 0,
    ...(call.usage ? call.usage : {}),
    ...(call.provider ? { provider: call.provider } : {}),
    ...(call.actualModel ?? call.requestedModel ? { model: call.actualModel ?? call.requestedModel } : {}),
    ...(call.calls?.length ? { calls: call.calls } : {}),
  };
}

// Guest turns share the conversation model, but use bounded, market-scoped history and
// the same read-only marketplace search authority as the authenticated experience.
router.post(
  "/ai/voice-transcription",
  express.raw({
    type: ["audio/webm", "audio/mp4", "audio/ogg", "audio/wav"],
    limit: "10mb",
  }),
  async (req, res): Promise<void> => {
    if (!enabled()) {
      res.status(404).json({ error: "هذه الميزة غير متاحة" });
      return;
    }
    const mimeType = req.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (
      !["audio/webm", "audio/mp4", "audio/ogg", "audio/wav"].includes(mimeType ?? "") ||
      !Buffer.isBuffer(req.body) ||
      req.body.length === 0
    ) {
      res.status(400).json({ error: "تعذر قراءة التسجيل الصوتي." });
      return;
    }
    let limited: Awaited<ReturnType<typeof consumeRateLimit>>;
    try {
      limited = await consumeRateLimit(
        [{
          scope: AUTH_RATE_LIMIT_SCOPE.guestAiPreview,
          value: normalizeClientIp(req.ip || req.socket.remoteAddress || ""),
        }],
        900,
        8,
      );
    } catch {
      res.setHeader("Retry-After", "30");
      res.status(503).json({ error: "التفريغ الصوتي غير متاح مؤقتًا." });
      return;
    }
    if (limited) {
      res.setHeader("Retry-After", String(limited.retryAfterSeconds));
      res.status(429).json({ error: "طلبات صوتية كثيرة. حاول لاحقًا." });
      return;
    }
    // The consent is kept in an account, so voice messages need one.
    if (!req.actor || !(await voiceConsent(req.actor.id)).granted) {
      res.status(req.actor ? 403 : 401).json(req.actor
        ? { error: "الرسالة الصوتية تحتاج موافقتك على استخدام الصوت أولًا.", code: "VOICE_CONSENT_REQUIRED" }
        : { error: "سجّل الدخول لترسل رسالة صوتية، أو اكتب رسالتك.", code: "SIGN_IN_REQUIRED" });
      return;
    }
    // Voice input is a paid provider call like any other: allowance, spend hold, then settle.
    const market = await marketFor(req);
    const owner: AiUsageOwner = req.actor
      ? { kind: "USER", userId: req.actor.id, market }
      : { kind: "GUEST", guestKey: guestKeyFor(req, res), market };
    // A provider the spend policy has no price for is skipped for the next one, not a refusal.
    const models = transcriptionModels();
    const reserve = () => reserveAiUsage({ owner, resource: "AUDIO_TRANSCRIPTION", idempotencyKey: `voice:${randomUUID()}`, expectedModels: models });
    let reserved = await reserve();
    while (!reserved.ok && reserved.reason === "MODEL_UNPRICED" && models.length > 1) {
      models.shift();
      reserved = await reserve();
    }
    if (!reserved.ok) {
      res.status(429).json({ error: usageLimitMessage(reserved, undefined, { plansConfigured: false, planHintAlreadyShown: true }), code: reserved.reason });
      return;
    }
    const reservationId = reserved.reservation.id;
    try {
      const hear = async () => {
        const value = await transcribe({ audio: req.body, mimeType, market, models });
        return { used: Boolean(value.text), value };
      };
      const bought = await (req.actor ? withinMediaQuota({ userId: req.actor.id, market, kind: "VOICE_MESSAGES", units: 1 }, hear) : hear()).catch(async (error) => {
        const calls = error instanceof TranscriptionFailed ? error.calls : [];
        await settleAiUsage(reservationId, { outcome: "PROVIDER_FAILED", providerCalls: calls.length, ...(calls.length ? { calls } : {}) }).catch(() => undefined);
        throw error;
      });
      if (!bought) {
        await releaseAiUsage(reservationId);
        res.status(429).json({ error: "خلصت رسائلك الصوتية المتاحة في باقتك هذا الشهر. يمكنك المتابعة بالكتابة.", code: "PLAN_LIMIT" });
        return;
      }
      const transcription = bought.value;
      await settleAiUsage(reservationId, {
        outcome: transcription.text ? "SUCCESS" : "INVALID_OUTPUT",
        providerCalls: transcription.calls.length,
        ...transcription.used,
        calls: transcription.calls,
      });
      const transcript = transcription.text;
      if (!transcript) {
        res.status(400).json({ error: "لم أتمكن من فهم التسجيل. حاول تسجيله مجددًا." });
        return;
      }
      res.json(
        TranscribeAiVoiceMessageResponse.parse({
          transcript: transcript.slice(0, 4000),
        }),
      );
    } catch (error) {
      req.log.warn(
        { code: error instanceof TranscriptionFailed ? error.code : "TRANSCRIPTION_FAILED" },
        "DINAR voice transcription failed",
      );
      res.status(503).json({ error: "تعذر تحويل التسجيل الصوتي الآن. حاول مجددًا لاحقًا." });
    }
  },
);

/**
 * One recording in pieces (lib/live-dictation.ts): the first call opens it, each answer carries the
 * text so far, and `last=1` returns the whole text. The page falls back on any refusal here.
 */
router.post(
  "/ai/voice-dictation",
  express.raw({ type: ["audio/webm", "audio/ogg"], limit: "1mb" }),
  async (req, res): Promise<void> => {
    const refuse = (status: number, error: string, code?: string) => void res.status(status).json({ error, ...(code ? { code } : {}) });
    if (!enabled() || !liveDictationEnabled()) return refuse(404, "هذه الميزة غير متاحة");
    const actor = req.actor;
    if (!actor) return refuse(401, "سجّل الدخول لترسل رسالة صوتية، أو اكتب رسالتك.", "SIGN_IN_REQUIRED");
    const last = req.query.last === "1";
    const audio = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const id = typeof req.query.id === "string" ? req.query.id : undefined;
    let dictation: Dictation | undefined;
    if (id) {
      dictation = dictationOf(id, actor.id);
      if (!dictation) return refuse(404, "انتهى التسجيل.");
    } else {
      if (!audio.length) return refuse(400, "تعذر قراءة التسجيل الصوتي.");
      const limited = await consumeRateLimit([{ scope: AUTH_RATE_LIMIT_SCOPE.guestAiPreview, value: normalizeClientIp(req.ip || req.socket.remoteAddress || "") }], 900, 8);
      if (limited) {
        res.setHeader("Retry-After", String(limited.retryAfterSeconds));
        return refuse(429, "طلبات صوتية كثيرة. حاول لاحقًا.");
      }
      if (!(await voiceConsent(actor.id)).granted) return refuse(403, "الرسالة الصوتية تحتاج موافقتك على استخدام الصوت أولًا.", "VOICE_CONSENT_REQUIRED");
      const market = await marketFor(req);
      const terms = keyterms(dialectWords(market.countryCode), await marketTitles(market.id));
      const reserved = await reserveAiUsage({ owner: { kind: "USER", userId: actor.id, market }, resource: "AUDIO_TRANSCRIPTION", idempotencyKey: `dictation:${randomUUID()}`, expectedModels: [LIVE_DICTATION_MODEL] });
      if (!reserved.ok) return refuse(429, usageLimitMessage(reserved, undefined, { plansConfigured: false, planHintAlreadyShown: true }), reserved.reason);
      const reservationId = reserved.reservation.id;
      // Counted before it is bought, and settled when the recording ends, whoever ends it.
      dictation = await new Promise<Dictation | undefined>((opened, failed) => {
        withinMediaQuota({ userId: actor.id, market, kind: "VOICE_MESSAGES", units: 1 }, async () => {
          const started = startDictation({ userId: actor.id, countryCode: market.countryCode, terms });
          opened(started);
          if (!started) return { used: false, value: false };
          const heard = await started.done;
          await settleAiUsage(reservationId, {
            outcome: heard.failed ? "PROVIDER_FAILED" : heard.text ? "SUCCESS" : "INVALID_OUTPUT",
            providerCalls: 1,
            ...LIVE_DICTATION_MODEL,
            calls: [{ kind: "PRIMARY", outcome: heard.failed ? "FAILED" : "SUCCESS", ...LIVE_DICTATION_MODEL, ...(heard.seconds ? { audioSeconds: heard.seconds } : { unitsUnreported: true }) }],
          });
          return { used: Boolean(heard.text) && !heard.failed, value: true };
        }).then(async (bought) => {
          if (!bought?.value) await releaseAiUsage(reservationId);
          opened(undefined);
        }).catch((error) => {
          req.log.warn("DINAR live dictation was not settled");
          failed(error);
        });
      });
      if (!dictation) return refuse(429, "خلصت رسائلك الصوتية المتاحة في باقتك هذا الشهر. يمكنك المتابعة بالكتابة.", "PLAN_LIMIT");
    }
    dictation.hear(audio);
    const heard = last ? await dictation.end() : undefined;
    if (heard?.failed || (!last && dictation.over)) return refuse(503, "تعذر تحويل التسجيل الصوتي الآن. حاول مجددًا لاحقًا.");
    res.json({ id: dictation.id, text: heard ? heard.text : dictation.text });
  },
);

router.post("/ai/preview", async (req, res) => {
  if (!enabled()) throw fail(404, "هذه الميزة غير متاحة");
  startCallLedger();
  let rateDecision: Awaited<ReturnType<typeof consumeRateLimit>>;
  try {
    rateDecision = await consumeRateLimit(
      [
        {
          scope: AUTH_RATE_LIMIT_SCOPE.guestAiPreview,
          value: normalizeClientIp(req.ip || req.socket.remoteAddress || ""),
        },
      ],
      900,
    );
  } catch {
    res.setHeader("Retry-After", "30");
    throw fail(503, "المحادثة غير متاحة مؤقتًا");
  }
  if (rateDecision) {
    res.setHeader("Retry-After", String(rateDecision.retryAfterSeconds));
    throw fail(429, "طلبات كثيرة. حاول لاحقًا.");
  }

  const {
    message: said,
    marketId,
    reasoningEffort,
    history = [],
    earlierUserTopics = [],
    query: previous,
    resourceIds,
    searchState: previousState,
    sellDraft,
  } = requestData(
    z
      .object({
        message: z.string().trim().min(1).max(2000),
        marketId: z.string().trim().min(1).max(32),
        reasoningEffort: z.enum(["low", "medium", "high"]).optional(),
        history: z
          .array(
            z
              .object({
                actor: z.enum(["USER", "ASSISTANT"]),
                body: z.string().max(1200),
              })
              .strict(),
          )
          .max(10)
          .optional(),
        // Topic hints only: read by the model turn below, never by routing or authorization.
        earlierUserTopics: z.array(z.string().trim().min(1).max(160)).max(6).optional(),
        query: z.string().max(200).optional(),
        resourceIds: z.array(z.string().max(200)).max(24).optional(),
        searchState: SearchStateSchema.optional(),
        // Guest-first (G1): the guest's draft in progress, re-validated by guestDraftPayload.
        sellDraft: z.object({ draft: z.unknown(), draftStep: z.string().max(40) }).strict().optional(),
      })
      .strict(),
    req.body,
  );
  // «احكيلي أكثر عن الأول» after a search is «تفاصيل الأول»: the result shown, never a name to look for.
  const message = (resourceIds && tellAboutResult(said)) || lookingFor(said) || said;
  const market = await marketFor(req);
  if (market.id !== marketId)
    throw fail(409, "تغيّر السوق؛ لم أستخدم سياق المحادثة السابق.");
  // A visitor in a market Jassim has not started in picks a started one, as in a closed market.
  const marketAvailable = isMarketAvailable(market) && (await marketStarted(market.id));
  // A visitor who asks to subscribe signs up first; the plans belong to an account.
  const wantsPlan = wantsJassimPlan(message);
  // «رصيد إعلاناتي انتهى»: what is left belongs to an account, so a visitor signs in.
  const needsAccount = !wantsPlan && Boolean(accountNeed(message));
  const surface = wantsPlan || needsAccount ? "AUTH" : surfaceIntent(message);
  const explicitGuestSell =
    surface === "SELL" ||
    GUEST_SELL_REQUEST.test(normalizeSearch(message));
  const sellerAdviceQuestion =
    explicitGuestSell && OPEN_GUEST_SELLER_QUESTION.test(message);
  const guestSurface =
    surface ?? (explicitGuestSell && !sellerAdviceQuestion ? "SELL" : undefined);
  // Jassim Bird is for accounts only (owner decision 2026-12-21): a visitor gets the free sign-up
  // card and no challenge, campaign or reward content before signing up.
  if (!req.actor && isGuestJassimBirdMessage(message))
    return sendGuestPreview(res, {
      body: GUEST_BIRD_SIGNUP_MESSAGE,
      requiresAuth: true,
      blocks: [{ type: "SURFACE", version: 1, payload: { resultSetId: randomUUID(), listings: [], surface: "AUTH", authMode: "REGISTER" } }],
    });
  // Signing up or in needs no market: «ابي افتح حساب عندكم» is never a search.
  const marketBoundIntent =
    surface !== "AUTH" && (
    (guestSurface === "SELL" && !sellerAdviceQuestion) ||
    surface === "CART" ||
    surface === "CHECKOUT" ||
    hasExplicitMarketplaceSearchIntent(message) ||
    GUEST_BUY_INTENT.test(normalizeSearch(message)));
  // One open market leaves nothing to choose, and an owner-set default that is open answers at once
  // (its name is on the results); otherwise the visitor picks one.
  const marketUnchosen = !req.actor && !req.cookies?.[GUEST_MARKET_COOKIE];
  const answersInDefault = marketAvailable && guestDefaultIsOwnerSet();
  if (marketUnchosen && marketBoundIntent && !answersInDefault && (!marketAvailable || (await publicMarkets()).filter((row) => isMarketAvailable(row) && row.started !== false).length > 1))
    return sendGuestPreview(res, marketSelectionPreview(market, true));
  if (!marketAvailable && marketBoundIntent)
    return sendGuestPreview(res, marketSelectionPreview(market));
  // «اشتري العرض 3», «قدّم عرض سعر على الإعلان رقم 3»: one of the listings shown. Its id travels with
  // the sign-in card, so the same request continues on the same listing after signing in.
  const chosenOrdinal = parseCommandNumbers(message).ordinal;
  const chosenId = resourceIds?.length ? (chosenOrdinal !== undefined ? resourceIds[chosenOrdinal - 1] : resourceIds.length === 1 ? resourceIds[0] : undefined) : undefined;
  // «بدي أشتريها»: the thing on screen, whatever the wording; «ها» is never a word to search for.
  const buysThatOne = PRONOUN_PURCHASE.test(normalizeBuyerText(message));
  const buysShown = !req.actor && marketAvailable && (buysThatOne || buysShownItem(message));
  const [chosen] = chosenId && (buysShown || GUEST_NEGOTIATION_OFFER_INTENT.test(normalizeSearch(message)))
    ? await searchMarketplaceListings(market, { allowedIds: [chosenId], limit: 1 })
    : [];
  const chosenContext = chosen ? { resourceIds: [chosen.id] } : {};
  if (buysShown && (resourceIds?.length || chosenOrdinal !== undefined || buysThatOne))
    return sendGuestPreview(res, chosen
      ? {
          body: `لطلب «${chosen.title}» أنشئ حسابك المجاني أو سجّل دخولك من البطاقة. بعدها أفتح لك بطاقة الطلب نفسه لتراجعه وتؤكده؛ لم يُرسل شيء بعد.`,
          requiresAuth: true,
          blocks: [{ type: "SURFACE", version: 1, payload: { resultSetId: randomUUID(), listings: [], surface: "AUTH", authMode: "REGISTER", ...chosenContext } }],
        }
      : {
          body: resourceIds?.length ? `أي عرض تريد؟ اكتب رقمه من 1 إلى ${resourceIds.length}، مثل «اشتري العرض 1».` : "لا أرى نتائج أمامك لأختار منها. ابحث عن المنتج أولًا، ثم اضغط زر الطلب على بطاقته.",
          blocks: [],
        });
  // «اربط متجري https://…» from a visitor: the sign-up card with its button, and the link continues after it.
  const storeLink = req.actor ? undefined : guestStoreLinkMessage(message, history.filter((entry) => entry.actor === "USER").map((entry) => entry.body));
  if (storeLink)
    return sendGuestPreview(res, {
      body: storeLink,
      requiresAuth: true,
      blocks: [{ type: "SURFACE", version: 1, payload: { resultSetId: randomUUID(), listings: [], surface: "AUTH", authMode: "REGISTER" } }],
    });
  // «اربط متجري», «أريد جاسم كونكت»: the owner's store, never a product to search for.
  if (!req.actor && connectEnabled() && connectJoinIntent(message)) {
    const joined = (await connectJoinTurn({ market, message })).result as { prompt?: unknown };
    return sendGuestPreview(res, {
      body: String(joined.prompt ?? ""),
      requiresAuth: true,
      blocks: [{ type: "SURFACE", version: 1, payload: { resultSetId: randomUUID(), listings: [], surface: "AUTH", authMode: "REGISTER" } }],
    });
  }
  // A delivery, a job or the plans from a visitor: read in code before the product search (lib/guest-asks.ts).
  if (!req.actor) {
    const said = normalizeSearch(message);
    const registerCard = [{ type: "SURFACE", version: 1, payload: { resultSetId: randomUUID(), listings: [], surface: "AUTH", authMode: "REGISTER" } }];
    const journey = guestJourneyAnswer(message);
    if (journey) return sendGuestPreview(res, { ...journey, blocks: journey.requiresAuth ? registerCard : [] });
    if (guestWholesaleAsk(message)) return sendGuestPreview(res, { body: GUEST_WHOLESALE_NOTE, requiresAuth: true, blocks: registerCard });
    if (guestPlansAsk(said)) return sendGuestPreview(res, { body: await guestPlansText(market), requiresAuth: true, blocks: registerCard });
    if (guestAdvertiseAsk(said)) return sendGuestPreview(res, { body: GUEST_ADVERTISE_NOTE, requiresAuth: true, blocks: registerCard });
    if (guestDeliveryAsk(said)) return sendGuestPreview(res, { body: GUEST_DELIVERY_NOTE, requiresAuth: true, blocks: registerCard });
    if (guestJobAsk(said)) return sendGuestPreview(res, { body: GUEST_JOB_NOTE, requiresAuth: true, blocks: registerCard });
    if (guestAccountAsk(message)) return sendGuestPreview(res, { body: GUEST_ACCOUNT_NOTE, requiresAuth: true, blocks: registerCard });
  }
  if (!req.actor && GUEST_NEGOTIATION_OFFER_INTENT.test(normalizeSearch(message)))
    return sendGuestPreview(res, {
      body: "عرض السعر يصل إلى البائع باسمك، لذلك يحتاج حسابًا. أنشئ حسابك المجاني أو سجّل دخولك؛ لن يُرسل أي عرض قبل مراجعتك للمبلغ.",
      requiresAuth: true,
      blocks: [
        {
          type: "SURFACE",
          version: 1,
          payload: {
            resultSetId: randomUUID(),
            listings: [],
            surface: "AUTH",
            authMode: "REGISTER",
            ...chosenContext,
          },
        },
      ],
    });
  const hasSearchContext = Boolean(
    previous || previousState || resourceIds?.length,
  );
  // After a search, a message refines it only when it reads as a refinement (filter, sort,
  // category or position); «ارجع لموضوع الطاقة» or «اشرح لي …» is a general turn again.
  const refinesSearch =
    resultPosition(message) !== undefined ||
    parseStructuredSearch(message, previousState ?? { search: previous ?? "", filters: [] }) !== undefined;
  // «حذاء رياضي», «هاتف»: a visitor who types only a product gets the listings themselves, with no model call.
  // «رخيصة» orders the results; it is not a word to look for.
  const bareWords = itemTokens(normalizeSearch(message).replace(/[؟?!.،,]/gu, " ").split(/\s+/u).filter((word) => word && !/^رخيص[هة]?$/u.test(word)));
  const bareProduct =
    !guestSurface && !sellerAdviceQuestion && marketAvailable && !/[؟?]/u.test(message) &&
    bareWords.length > 0 && bareWords.length <= 4 &&
    !isRequestOnly(bareWords) && !isVagueRequest(message) &&
    !GUEST_SELLER_INTENT.test(normalizeSearch(message)) &&
    ((await listMarketplaceCategories()).some((category) => bareWords.length === 1 && category.aliases.some((alias) => normalizeSearch(alias) === bareWords[0])) ||
      (!isDescriptiveOnly(bareWords) && (await searchMarketplaceListings(market, { search: bareWords.join(" "), conversational: true, sponsoredPlacement: false, limit: 1 })).length > 0));
  const generalTurn =
    sellerAdviceQuestion ||
    (!guestSurface && !bareProduct &&
      !hasExplicitMarketplaceSearchIntent(message) &&
      (!hasSearchContext ||
        GUEST_SELLER_INTENT.test(normalizeSearch(message)) ||
        // «شو بتنصحني لابتوب للدراسة»: advice, not words to look for; «شو أفضل واحد فيهم» is about the results.
        (ASKS_ADVICE.test(message) && !/(?:فيهم|منهم|بينهم|هدول|هذول|هؤلاء)/u.test(message)) ||
        (isGeneralRequest(message) && !refinesSearch)));
  let modelSearchQuery: string | undefined;

  // Guest-first (G1): a guest prepares a real listing draft with the same draft engine. The draft
  // lives in the guest's browser and is re-validated every turn; nothing is saved or published.
  // Publishing needs an account: the finished draft asks for one, and after sign-in the same
  // draft returns for the seller's own review and explicit confirmation.
  const guestDraft = sellDraft ? guestDraftPayload(sellDraft) : undefined;
  const guestDraftOpen = Boolean(guestDraft && !["published", "cancelled", "choose_draft"].includes(guestDraft.draftStep));
  // A message with its own surface («ابي افتح حساب», «سلتي») keeps that path while a draft is open.
  if (marketAvailable && ((guestSurface === "SELL" && !sellerAdviceQuestion) || (guestDraftOpen && !guestSurface))) {
    if (guestDraftOpen && guestDraft!.draftStep === "review" && isPublishDraftRequest(message))
      return sendGuestPreview(res, {
        body: "إعلانك أصبح جاهزًا. أنشئ حسابك المجاني حتى نحفظ الإعلان باسمك ونتمكن من نشره؛ بعد الدخول تراجعه وتؤكد النشر بنفسك.",
        requiresAuth: true,
        blocks: [{ type: "SURFACE", version: 1, payload: { resultSetId: randomUUID(), listings: [], surface: "AUTH", authMode: "REGISTER" } }],
      });
    // A question in the middle of a draft keeps the ordinary path; the draft waits.
    const sideQuestion = guestDraftOpen && guestSurface !== "SELL" && OPEN_GUEST_SELLER_QUESTION.test(message) && !draftFieldEdit(message);
    if (!sideQuestion) {
      const drafted = await listingDraft("", message, guestSurface === "SELL" ? "SELL" : undefined, [], undefined, undefined, { previous: guestDraft });
      // Selling needs an account (owner decision 2027-01-01): a new sale keeps the guest's facts in the
      // draft, but the answer is the sign-up button, not the next question (the price type had no buttons).
      const signUpFirst = !guestDraftOpen;
      if (drafted?.kind === "SURFACE" && drafted.draft)
        return sendGuestPreview(res, {
          body: signUpFirst ? GUEST_SELL_NOTE : String(drafted.prompt ?? ""),
          ...(signUpFirst ? { requiresAuth: true } : {}),
          blocks: [...(signUpFirst ? [{ type: "SURFACE", version: 1, payload: { resultSetId: randomUUID(), listings: [], surface: "AUTH", authMode: "REGISTER" } }] : []), {
            type: "SURFACE",
            version: 1,
            payload: {
              resultSetId: randomUUID(),
              listings: [],
              surface: "SELL",
              draft: drafted.draft,
              draftStep: drafted.draftStep,
              ...(drafted.draftReview ? { draftReview: drafted.draftReview } : {}),
              ...(drafted.cardPresentation ? { cardPresentation: drafted.cardPresentation } : {}),
            },
          }],
        });
    }
  }

  // Guest-first (G2): reading the results on screen needs no account. A comparison and a question
  // about a listing's price or characteristics are answered from published records only (the
  // server reads the ids itself; the client only names them). Asking the seller is a message in
  // the asker's name, so it shows the sign-in card with that reason.
  if (resourceIds?.length && marketAvailable && !guestSurface) {
    const read =
      (await guestComparison(message, resourceIds, market)) ??
      (await executeListingFactQuestion({ conversationId: "", message, market, guestResourceIds: resourceIds }));
    if (read && read.result.kind === "SURFACE") {
      const result = read.result;
      const prompt = String(result.prompt ?? "");
      if (result.surface === "AUTH")
        return sendGuestPreview(res, {
          body: prompt,
          requiresAuth: true,
          blocks: [{ type: "SURFACE", version: 1, payload: { resultSetId: randomUUID(), listings: [], surface: "AUTH", authMode: "REGISTER" } }],
        });
      return sendGuestPreview(res, {
        body: prompt,
        blocks: result.surface === "COMPARISON" && result.comparison
          ? [{ type: "SURFACE", version: 1, payload: { resultSetId: randomUUID(), listings: [], surface: "COMPARISON", comparison: result.comparison, resourceIds: result.resourceIds } }]
          : [],
      });
    }
  }

  if (guestSurface && !sellerAdviceQuestion) {
    const privateSurface = GUEST_PRIVATE_SURFACES.has(guestSurface);
    const authMode = guestSurface === "AUTH" ? (wantsPlan ? "REGISTER" : authIntentMode(message) ?? "LOGIN") : undefined;
    return sendGuestPreview(res, {
      body:
        wantsPlan
          ? "للاشتراك في Go أو Pro أنشئ حسابك أولًا من البطاقة أدناه، أو سجّل دخولك إن كان لديك حساب. بعدها قل «أريد أن أشترك» لأعرض لك الباقات."
          : needsAccount
          ? "حصتك واشتراكك محفوظان في حسابك. سجّل دخولك من البطاقة أدناه، ثم أعد سؤالك لأعرض المتبقي وما يمكنك شراؤه."
          : authMode === "REGISTER"
          ? "أنشئ حسابك من البطاقة أدناه، وستبقى محادثتك كما هي."
          : authMode === "LOGIN"
          ? "سجّل دخولك من البطاقة أدناه، وستتابع من حيث توقفت."
          : privateSurface
          ? "طلباتك وسجلاتك محفوظة في حسابك. سجّل دخولك من البطاقة لعرضها هنا."
          : guestSurface === "UNSUPPORTED"
          ? "هذه الخدمة المتخصصة غير متاحة حاليًا."
          : "تفضل، تابع من البطاقة.",
      ...(guestSurface === "SELL" || privateSurface
        ? { requiresAuth: true }
        : {}),
      blocks: [
        {
          type: "SURFACE",
          version: 1,
          payload: {
            resultSetId: randomUUID(),
            listings: [],
            surface: guestSurface,
            ...(authMode ? { authMode } : {}),
            ...(guestSurface === "SELL" ? { guestSellerIntent: true } : {}),
          },
        },
      ],
    });
  }

  // Phase 1 basic mode (DINAR_SEARCH_BASIC_MODE, off by default): a visitor whose free replies are spent, or who
  // finds no model with room, still gets the market searched with their own words instead of only a refusal,
  // when those words name something that is on sale. No model is asked and nothing is counted.
  let basicModeNote = "";
  let basicModeQuery: string | undefined;
  const searchInsteadOfRefusing = async (): Promise<boolean> => {
    if (!searchBasicModeEnabled() || !marketAvailable || sellerAdviceQuestion || GUEST_SELLER_INTENT.test(normalizeSearch(message))) return false;
    if (!bareWords.length || isRequestOnly(bareWords) || isDescriptiveOnly(bareWords)) return false;
    // The whole wording first, else the item it opens with («لابتوب» in «بدي لابتوب للبرمجة بسعر مناسب»).
    const probe = async (search: string) => (await searchMarketplaceListings(market, { search, conversational: true, sponsoredPlacement: false, limit: 1 }).catch(() => [])).length > 0;
    const head = bareWords.find((word) => !BASIC_MODE_LEAD_WORDS.test(word) && [...word].length >= 3);
    const query = (await probe(bareWords.join(" "))) ? bareWords.join(" ") : head && !isDescriptiveOnly([head]) && (await probe(head)) ? head : undefined;
    if (!query) return false;
    basicModeQuery = query;
    basicModeNote = BASIC_MODE_NOTE;
    return true;
  };

  guestModelTurn: if (generalTurn) {
    // The same general question from another visitor: the answer is written already (guest-answer-cache.ts).
    const answerKey = guestAnswerKey({ message, marketId: market.id, firstMessage: !history.length && !earlierUserTopics.length && !resourceIds?.length && !previous && !previousState && !sellDraft, effort: reasoningEffort });
    const written = cachedGuestAnswer(answerKey);
    if (written) {
      res.locals.guestAnswerReused = true;
      return sendGuestPreview(res, { body: written, blocks: [] });
    }
    // G1: guests have their own small allowance keyed by an HMAC of the client address; it is
    // never merged into an account after sign-in (the account starts its own FREE allowance).
    const guestOwner = { kind: "GUEST" as const, guestKey: guestKeyFor(req, res), market };
    const prepared = await prepareGuestModelTurn(
      { market, message },
      (req.app.locals as { conversationModelGateway?: ConversationModelGateway })
        .conversationModelGateway,
    );
    if (prepared.kind === "PAID_MODEL_REFUSED")
      return sendGuestPreview(res, {
        body: "في وضع الضيف تتوفر النماذج المجانية فقط. لم أرسل طلبًا إلى نموذج مدفوع ولم يُخصم شيء.",
        blocks: [],
      });
    if (prepared.kind === "NO_CAPACITY") {
      if (await searchInsteadOfRefusing()) break guestModelTurn;
      return sendGuestPreview(res, { body: NO_CAPACITY_MESSAGE, blocks: [] });
    }
    if (prepared.kind === "FREE_MODEL_REFUSED")
      return sendGuestPreview(res, {
        body: "لم يُعتمد نموذج مجاني ثابت من OpenRouter لهذا الطلب؛ لم أرسل أي طلب إلى مزود آخر.",
        blocks: [],
      });
    // Own allowance first: a visitor whose allowance is spent is refused here and never touches the
    // address counter, which counts successful replies only (see guestAddressDayLimited).
    const reserved = await reserveAiUsage({
      owner: guestOwner,
      resource: "TEXT_REQUEST",
      idempotencyKey: `guest:${randomUUID()}`,
      ...(prepared.kind === "READY" && prepared.enforced
        ? { expectedModels: prepared.expectedModels, requireApprovedModels: true }
        : {}),
    });
    if (!reserved.ok) {
      if ((reserved.reason === "USER_ALLOWANCE_EXHAUSTED" || reserved.reason === "TOKEN_ALLOWANCE_EXHAUSTED") && (await searchInsteadOfRefusing()))
        break guestModelTurn;
      // Plan advisor: Guest→Free as one card at most once a day; the refusal text is unchanged.
      const planRecommendation = await planCardForRefusal(reserved, guestOwner);
      return sendGuestPreview(res, {
        body: guestRefusalMessage(reserved),
        blocks: planRecommendation
          ? [{ type: "SURFACE", version: 1, payload: { surface: "ADVICE", resultSetId: randomUUID(), listings: [], advice: { kind: "CLARIFICATION_REQUIRED", scope: "CONVERSATION", planRecommendation } } }]
          : [],
      });
    }
    if (await guestAddressDayLimited(guestClientIp(req))) {
      await releaseAiUsage(reserved.reservation.id).catch(() => undefined);
      if (await searchInsteadOfRefusing()) break guestModelTurn;
      return sendGuestPreview(res, { body: GUEST_DAY_EXHAUSTED_MESSAGE, blocks: [] });
    }
    let outcome: Awaited<ReturnType<typeof executeGuestModelTurn>>;
    try {
      const answer = () => executeGuestModelTurn({ market, message, history, earlierUserTopics, reasoningEffort }, prepared);
      // The model's writing is nearly all of the wait: a visitor whose app asks for it reads it as it comes.
      outcome = await (String(req.headers.accept ?? "").includes("text/event-stream") ? withReplyDraftSink(guestDraftSink(res), answer) : answer());
    } catch (error) {
      await settleAiUsage(reserved.reservation.id, { outcome: "PROVIDER_FAILED", providerCalls: 1 }).catch(() => undefined);
      throw error;
    }
    await settleAiUsage(reserved.reservation.id, guestUsageMeasurement(outcome));
    if (outcome?.ok) await countGuestAddressReply(guestClientIp(req));
    if (!outcome)
      return sendGuestPreview(res, {
        body: modelFailureMessage("NOT_CONFIGURED"),
        blocks: [],
      });
    if (!outcome.ok)
      return sendGuestPreview(res, {
        body: modelFailureMessage(outcome.reason),
        blocks: [],
      });
    if (outcome.toolRequest)
      return sendGuestPreview(res, {
        body: modelFailureMessage("MALFORMED"),
        blocks: [],
      });

    const turn = outcome.turn;
    const isSearchSuggestion =
      turn.suggestedAction === "SEARCH_LISTINGS" ||
      turn.responseKind === "SEARCH_INTENT" ||
      // A short product phrase answered with a bare «تفضل»: the market is searched instead.
      (turn.goal === "BUY" && bareWords.length <= 4 && bareWords.length > 0 && Boolean(turn.entities?.item?.trim()) &&
        itemTokens(normalizeSearch(turn.entities!.item!).split(/\s+/u).filter(Boolean)).join(" ") === bareWords.join(" "));
    if (isSearchSuggestion) {
      if (!marketAvailable)
        return sendGuestPreview(res, marketSelectionPreview(market));
      const item = turn.entities?.item?.trim();
      const normalizedItem = item ? normalizeSearch(item) : "";
      if (
        !item ||
        normalizedItem.length < 2 ||
        !normalizeSearch(message).includes(normalizedItem) ||
        turn.confidence < 0.65
      )
        return sendGuestPreview(res, {
          body: "ما المنتج الذي تريد البحث عنه داخل عروض جاسم؟",
          blocks: [],
        });
      modelSearchQuery = item;
    } else if (
      turn.suggestedAction === "CREATE_LISTING_DRAFT" &&
      isGroundedSellerDraftRequest(message, turn)
    ) {
      if (!marketAvailable)
        return sendGuestPreview(res, marketSelectionPreview(market));
      return sendGuestPreview(res, {
        body: "سجّل الدخول لإكمال مسودة الإعلان. لم ننشئ إعلانًا ولم ننشر شيئًا.",
        requiresAuth: true,
        blocks: [
          {
            type: "SURFACE",
            version: 1,
            payload: {
              resultSetId: randomUUID(),
              listings: [],
              surface: "SELL",
              guestSellerIntent: true,
            },
          },
        ],
      });
    } else if (turn.suggestedAction === "CREATE_LISTING_DRAFT") {
      return sendGuestPreview(res, {
        body: "لم أبدأ مسودة إعلان. إذا أردت إعداد إعلان، اذكر الغرض الذي تريد عرضه.",
        blocks: [],
      });
    } else if (
      turn.suggestedAction &&
      turn.suggestedAction !== "NONE"
    ) {
      return sendGuestPreview(res, {
        body: "هذا الإجراء يُنفَّذ باسمك، لذلك يحتاج حسابًا. أنشئ حسابك المجاني أو سجّل دخولك من البطاقة؛ لم يُنفَّذ أي شيء، وستراجعه قبل تنفيذه.",
        requiresAuth: true,
        blocks: [],
      });
    } else {
      const withheld = (turn.goal === "BUY" || turn.goal === "SELL" || turn.goal === "NEGOTIATE") ? claimsCompletedAction(turn.conversationalReply) : claimsUsersCompletedAction(turn.conversationalReply);
      // Only a complete, general answer is kept for the next visitor; a market task is always answered anew.
      if (!withheld && !outcome.replyFiltered && outcome.modelCall.calls?.at(-1)?.outcome === "SUCCESS" && (!turn.goal || turn.goal === "GENERAL") && turn.responseKind === "CONVERSATIONAL_RESPONSE") keepGuestAnswer(answerKey, turn.conversationalReply);
      return sendGuestPreview(res, {
        // A guest has no ledger at all: model text that reports a commercial outcome is withheld.
        body: withheld
          ? MODEL_CLAIM_WITHHELD
          : turn.conversationalReply + (await guestRemainingNote(guestOwner)),
        blocks: [],
      });
    }
  }

  if (!marketAvailable)
    return sendGuestPreview(res, marketSelectionPreview(market));
  const [categoryRows, knownCities] = await Promise.all([
    listMarketplaceCategories(),
    publishedListingCities(market.id),
  ]);
  const categories = categoryRows.map(categorySchema);
  const previousStructured = previousState ?? {
    search: previous ?? "",
    filters: [],
  };
  // «رخيصة» asks for the cheapest first; it is never a word a listing must contain.
  const searchMessage = message.replace(/(?:بسعر\s+)?رخيص(?:ة|ه)?(?=\s|$|[؟?!.،,])/u, "الأرخص");
  const structured = parseStructuredSearch(
    searchMessage,
    previousStructured,
    categories,
    { knownCities },
  );
  const parsedQuery = structured?.search ?? contextualQuery(message, previous);
  const query = modelSearchQuery ?? parsedQuery;
  const position = resultPosition(message);
  if (
    (!structured && position === undefined && isVagueRequest(message)) ||
    (!query &&
      !structured?.categoryId &&
      !previousState?.categoryId &&
      !structured?.filters.length) ||
    /^(شيء|خدمة|اشتري|شراء)$/.test(query)
  ) {
    return sendGuestPreview(res, {
      body: "ما المنتج أو الخدمة التي تحتاجها؟ اذكر النوع والمواصفات لنبحث في السوق.",
      blocks: [],
    });
  }
  const reference =
    position === undefined ? undefined : resourceIds?.[position];
  if (position !== undefined && resourceIds && !reference)
    return sendGuestPreview(res, {
      body: resourceIds.length ? `لا يوجد عرض رقم ${position + 1} في النتائج الظاهرة؛ اختر من 1 إلى ${resourceIds.length}.` : "لا توجد نتائج ظاهرة الآن لأفتح لك واحدة منها. اكتب ما تبحث عنه وأعرضه لك.",
      blocks: [],
    });
  const keepPrevious = Boolean(
    previousState && (query === previous || reference !== undefined),
  );
  const activeSearchState =
    structured
      ? { ...structured, search: query }
      : reference && previousState
        ? previousState
        : {
            search: query,
            ...(keepPrevious && previousState?.categoryId
              ? { categoryId: previousState.categoryId }
              : {}),
            filters: keepPrevious ? previousState?.filters ?? [] : [],
            ...(keepPrevious && previousState?.sort
              ? { sort: previousState.sort }
              : {}),
          };
  const runPreview = (search: string) =>
    searchMarketplaceListings(
      market,
      reference
        ? { allowedIds: [reference], limit: 1 }
        : {
            search,
            conversational: true,
            categoryId: activeSearchState.categoryId,
            filters: activeSearchState.filters,
            sort: activeSearchState.sort,
          },
    );
  let listings = await runPreview(activeSearchState.search);
  if (!listings.length && !reference && activeSearchState.categoryId) {
    const { aliasWords, remaining } = categoryAliasWords(
      categories.find((category) => category.id === activeSearchState.categoryId),
      activeSearchState.search,
    );
    // «هاتف» with no phone on sale: the rest of the category is not an answer to it.
    if (aliasWords.length && !isRequestOnly(normalizeSearch(remaining).split(/\s+/u).filter(Boolean))) listings = await runPreview(remaining);
  }
  let dropped: string[] | undefined;
  if (!listings.length && !reference) {
    const relaxed = await boundedItemRelaxation(activeSearchState.search, normalizeSearch, runPreview);
    if (relaxed) { listings = relaxed.listings; dropped = relaxed.dropped; }
  }
  // Basic mode: the words that found listings when the visitor's replies were spent, and which words they left out.
  if (!listings.length && !reference && basicModeQuery) {
    listings = await runPreview(basicModeQuery);
    const kept = new Set(basicModeQuery.split(/\s+/u));
    const left = bareWords.filter((word) => !kept.has(word) && !BASIC_MODE_LEAD_WORDS.test(word));
    if (listings.length && left.length) dropped = left;
  }
  // A market with nothing published yet: say so, and point to the market picker (guest test 2027-01-01).
  const emptyMarketNote = !listings.length && !reference && !(await searchMarketplaceListings(market, { limit: 1, sponsoredPlacement: false }).catch(() => [{}])).length
    ? ` لا توجد عروض منشورة في سوق ${market.countryNameAr} بعد؛ غيّر السوق من القائمة الجانبية لترى الأسواق التي فيها عروض.`
    : "";
  return sendGuestPreview(res, {
    query: reference ? previous : query,
    searchState: activeSearchState,
    body: basicModeNote + (dropped
      ? `لم أجد ما يذكر «${dropped.join(" ")}»، وهذه أقرب العروض لبقية طلبك.`
      : listings.length
      ? `وجدت ${countAr(listings.filter((listing) => !listing.isSponsored).length || listings.length, { one: "نتيجة واحدة", two: "نتيجتين", few: "نتائج", many: "نتيجة" })} في ${marketUnchosen ? `سوق ${market.countryNameAr}. لدولة أخرى غيّر السوق من القائمة الجانبية` : "سوقك"}.`
      : `${activeSearchState.search ? `لا يوجد «${activeSearchState.search}» معروض` : "لا توجد عروض مطابقة"} في سوق ${market.countryNameAr} الآن.${emptyMarketNote || " جرّب اسمًا آخر أو وصفًا أقصر."} سجّل الدخول لحفظ المحادثة ومتابعة البحث بسياقه.`),
    blocks: [
      {
        type: "LISTING_RESULTS",
        version: 1,
        payload: {
          resultSetId: randomUUID(),
          resourceIds: listings.map((listing) => listing.id),
          searchState: activeSearchState,
          ...(reference ? { presentation: "DETAILS" } : {}),
          listings,
          // Guest-first (G3): which store the guest's smart card shows (same rule as an account's).
          ...(!reference && smartStoreCardsEnabled() && cardSourceForResults(listings as ListingRecord[], activeSearchState.search)
            ? { guestCard: cardSourceForResults(listings as ListingRecord[], activeSearchState.search) }
            : {}),
        },
      },
    ],
  });
});

// Voice output: the server says which engine reads replies; BROWSER means the device does it.
/**
 * Plan advisor «ليس الآن»: no suggestion for this trigger for 7 days. For the signed-in account or
 * the visitor's own guest id; 404 while the advisor is off. Writes one keyed row, nothing else.
 */
router.post("/ai/plan-advisor/dismiss", async (req, res): Promise<void> => {
  if (!planAdvisorEnabled()) {
    res.status(404).json({ error: "غير متاح" });
    return;
  }
  const body = z.object({ trigger: z.enum(PLAN_ADVISOR_TRIGGERS), target: z.enum(PLAN_ADVISOR_TARGETS).optional() }).strict().safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "طلب غير صالح" });
    return;
  }
  const market = await marketFor(req);
  const owner: AiUsageOwner = req.actor ? { kind: "USER", userId: req.actor.id, market } : { kind: "GUEST", guestKey: guestKeyFor(req, res), market };
  const until = await dismissPlanSuggestion(owner, body.data.trigger);
  if (body.data.target) await countPlanAdvisorEvent(body.data.trigger, body.data.target, "DISMISSED");
  res.set("Cache-Control", "no-store").json({ dismissedUntil: until.toISOString() });
});

// PR-4 analytics: the card's own action was used (sign up / compare plans). Counts only; the
// server itself counts SHOWN, and DISMISSED above.
router.post("/ai/plan-advisor/event", async (req, res): Promise<void> => {
  if (!planAdvisorEnabled()) {
    res.status(404).json({ error: "غير متاح" });
    return;
  }
  const body = z.object({ trigger: z.enum(PLAN_ADVISOR_TRIGGERS), target: z.enum(PLAN_ADVISOR_TARGETS), event: z.literal("ACTION") }).strict().safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "طلب غير صالح" });
    return;
  }
  await countPlanAdvisorEvent(body.data.trigger, body.data.target, "ACTION");
  res.set("Cache-Control", "no-store").status(204).end();
});

router.get("/admin/plan-advisor/stats", requireAuth, async (req, res): Promise<void> => {
  if (req.actor?.role !== "ADMIN") {
    res.status(403).json({ error: "هذه الصفحة متاحة لإدارة السوق فقط" });
    return;
  }
  res.set("Cache-Control", "no-store").json({ days: 30, rows: await planAdvisorStats(30) });
});

/** Engines bought from a provider; PIPER is our own server and BROWSER is the device. */
const PAID_SPEECH = new Set(["GROQ", "AZURE", "ELEVENLABS"]);
router.get("/ai/speech-config", requireAuth, async (req, res) => {
  let engine = speechEngine();
  // ElevenLabs may keep what it reads: without the account's voice consent the device reads instead.
  if (engine === "ELEVENLABS" && !(await voiceConsent(req.actor!.id)).granted) engine = "BROWSER";
  // With savings on, the device's own voice reads unless the account's plan still has paid readings.
  if (voiceSavingsEnabled() && PAID_SPEECH.has(engine) && !(await mediaLeft(req.actor!.id, "READ_ALOUD_CHARS", await accountMediaLimits(req.actor!.id, await marketFor(req), "READ_ALOUD_CHARS")))) engine = "BROWSER";
  res.setHeader("Cache-Control", "no-store");
  res.json({ engine, maxChars: speechMaxChars(engine) });
});

const SpeechInput = z.object({ text: z.string().min(1).max(PIPER_TTS_MAX_CHARS) }).strict();
router.post("/ai/speech", requireAuth, async (req, res): Promise<void> => {
  const parsed = SpeechInput.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "نص غير صالح للقراءة." });
    return;
  }
  const consented = speechEngine() === "ELEVENLABS" && (await voiceConsent(req.actor!.id)).granted;
  // The account's voice; when it cannot be read, the main one.
  const voices = consented && voiceProfilesEnabled()
    ? [await currentVoice(req.actor!.id).then(({ voice }) => voice, () => MAIN_VOICE), MAIN_VOICE].map((key) => voiceProfile(key).providerVoiceId)
    : undefined;
  const speak = () => synthesizeSpeech({ text: parsed.data.text, accountId: req.actor!.id, consented, voices });
  const result = PAID_SPEECH.has(speechEngine())
    ? (await withinMediaQuota({ userId: req.actor!.id, market: await marketFor(req), kind: "READ_ALOUD_CHARS", units: parsed.data.text.trim().length || 1 }, async () => {
        const value = await speak();
        return { used: value.ok && value.engine !== "PIPER", value };
      }))?.value ?? { ok: false as const, reason: "DAILY_LIMIT" as const }
    : await speak();
  if (!result.ok) {
    // The client reads the text with the device's own voice instead; nothing was charged.
    res.status(result.reason === "DAILY_LIMIT" ? 429 : result.reason === "NOT_ARABIC" || result.reason === "TOO_LONG" ? 422 : 503).json({ error: "القراءة الصوتية من الخادم غير متاحة الآن.", code: result.reason });
    return;
  }
  res.setHeader("Content-Type", result.contentType);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Speech-Engine", result.engine);
  res.send(result.audio);
});

router.post("/ai/conversations", requireAuth, async (req, res) => {
  if (!enabled()) throw fail(404, "هذه الميزة غير متاحة");
  const market = await marketFor(req);
  const [row] = await db
    .insert(conversations)
    .values({
      id: randomUUID(),
      orderId: null,
      ownerUserId: req.actor!.id,
      marketId: market.id,
      kind: "AI",
      title: NEW_CONVERSATION_TITLE,
    })
    .returning();
  res
    .status(201)
    .json(CreateAiConversationResponse.parse(conversationView(row)));
});

router.post("/ai/conversations/:id/copies", requireAuth, async (req, res): Promise<void> => {
  if (!enabled()) throw fail(404, "هذه الميزة غير متاحة");
  const { id } = requestData(CopyAiConversationParams, req.params);
  const input = requestData(CopyAiConversationBody, req.body);
  const { conversation: source } = await ownedConversation(req, id);
  const sourceRows = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, source.id))
    .orderBy(messages.createdAt);
  const copyableRows = sourceRows.filter((row) => row.actor === "USER" || row.actor === "ASSISTANT");
  let rowsToCopy = copyableRows;
  if (input.beforeMessageId) {
    const anchorIndex = copyableRows.findIndex((row) => row.id === input.beforeMessageId);
    if (anchorIndex < 0) {
      res.status(404).json({ error: "رسالة التعديل غير موجودة." });
      return;
    }
    if (
      copyableRows[anchorIndex]!.actor !== "USER" ||
      copyableRows[anchorIndex]!.senderId !== req.actor!.id
    ) {
      res.status(400).json({ error: "يمكن تعديل رسائلك أنت فقط." });
      return;
    }
    // An edit re-sends text only. A message that carried photos, a video or a location cannot be
    // re-sent faithfully as text, so it is not editable (the original stays as it is).
    const anchorMeta = copyableRows[anchorIndex]!.metadata;
    if (
      (Array.isArray(anchorMeta.imageObjectPaths) && anchorMeta.imageObjectPaths.length) ||
      (Array.isArray(anchorMeta.videoObjectPaths) && anchorMeta.videoObjectPaths.length) ||
      anchorMeta.locationDigest
    ) {
      res.status(400).json({ error: "لا يمكن تعديل رسالة فيها صور أو فيديو أو موقع. أرسل رسالة جديدة بدلًا منها." });
      return;
    }
    rowsToCopy = copyableRows.slice(0, anchorIndex);
  }

  const copyId = randomUUID();
  const title = `نسخة من ${source.title}`.slice(0, 80);
  const copied = await db.transaction(async (tx) => {
    const [conversation] = await tx
      .insert(conversations)
      .values({
        id: copyId,
        orderId: null,
        ownerUserId: req.actor!.id,
        marketId: source.marketId,
        kind: "AI",
        title,
      })
      .returning();
    // Copies are historical context, not future turns. Future-dating a long copy
    // can sort a newly submitted edit before its context and out of the visible
    // tail after hydration. Keep strict order, ending before the next live turn.
    const baseTime = Date.now() - rowsToCopy.length;
    const copiedMessages = rowsToCopy.length
      ? await tx
          .insert(messages)
          .values(rowsToCopy.map((row, index) => ({
            id: randomUUID(),
            conversationId: copyId,
            senderId: row.actor === "USER" ? req.actor!.id : null,
            body: row.body,
            actor: row.actor,
            contentType: "TEXT",
            // Lineage only: the source message this row restates and, for an edit, the message the
            // edit replaces. No turn status, receipt or cart key is carried, so nothing replays.
            metadata: {
              copiedFrom: { conversationId: source.id, messageId: row.id },
              ...(input.beforeMessageId ? { editOf: input.beforeMessageId } : {}),
            },
            createdAt: new Date(baseTime + index),
          })))
          .returning()
      : [];
    return { conversation: conversation!, messages: copiedMessages };
  });
  res.status(201).json(CopyAiConversationResponse.parse({
    conversation: conversationView(copied.conversation),
    messages: copied.messages.map((row) => ({
      id: row.id,
      actor: row.actor,
      body: row.body,
      createdAt: row.createdAt.toISOString(),
      blocks: [],
    })),
  }));
});

type GuestHandoffInput = z.infer<typeof CreateAiGuestHandoffBody>;

function handoffContinuationStatus(
  row: typeof messages.$inferSelect | undefined,
):
  | "NOT_STARTED"
  | "PENDING"
  | "FAILED"
  | "COMPLETED"
  | "UNCERTAIN" {
  switch (row?.metadata.turnStatus) {
    case "pending":
      return "PENDING";
    case "failed":
      return "FAILED";
    case "completed":
      return "COMPLETED";
    case "uncertain":
      return "UNCERTAIN";
    default:
      return row ? "UNCERTAIN" : "NOT_STARTED";
  }
}

router.get("/ai/vision-capability", requireAuth, (req, res) => {
  const provider = req.app.locals.listingPhotoSuggestionProvider as
    | { capability?: () => ListingPhotoVisionCapability }
    | undefined;
  res.json(
    provider?.capability?.() ??
      unavailableListingPhotoVisionCapability(),
  );
});

router.post("/ai/conversations/guest-handoff", requireAuth, async (req, res): Promise<void> => {
  if (!enabled()) throw fail(404, "هذه الميزة غير متاحة");
  const input = requestData(CreateAiGuestHandoffBody, req.body);
  if (
    input.continuation &&
    !isSafeGuestHandoffText(input.continuation.body)
  )
    throw fail(400, "تعذر استئناف الرسالة لأنها تحتوي على بيانات خاصة.");
  if (input.userId !== req.actor!.id)
    throw fail(409, "تعذر ربط المحادثة بهذا الحساب");
  const market = await marketFor(req);
  if (input.marketId !== market.id)
    throw fail(400, "تغيّر السوق؛ لم أستخدم سياق المحادثة السابق.");
  const continuationListingId = input.continuation?.listingId;
  const continuationListing = continuationListingId
    ? (await searchMarketplaceListings(market, {
        allowedIds: [continuationListingId],
        limit: 1,
      }))[0]
    : undefined;
  if (continuationListingId && continuationListing?.id !== continuationListingId)
    throw fail(409, "تعذر استعادة الإعلان المحدد؛ لم يُستأنف العرض.");

  const inputMessageIds = input.messages.map((message) => message.id);
  if (
    new Set(inputMessageIds).size !== inputMessageIds.length ||
    inputMessageIds.includes(input.handoffId) ||
    (input.continuation &&
      inputMessageIds.includes(input.continuation.messageId))
  )
    throw fail(400, "رسائل المحادثة غير صالحة");

  const safeMessages = sanitizeGuestHandoffMessages(input.messages);
  // The visitor's search cards: ids only, read again from this market before anything is stored.
  const replies = new Set(safeMessages.filter((message) => message.actor === "ASSISTANT").map((message) => message.id));
  const handedCards = (input.cards ?? []).filter((card, index, all) => replies.has(card.messageId) && all.findIndex((other) => other.messageId === card.messageId) === index);
  const liveIds = new Set(
    handedCards.length
      ? (await searchMarketplaceListings(market, { search: "", allowedIds: [...new Set(handedCards.flatMap((card) => card.resourceIds))], viewerId: req.actor!.id, limit: 144 })).map((listing) => listing.id)
      : [],
  );
  const cards = handedCards.flatMap((card) => {
    const resourceIds = [...new Set(card.resourceIds)].filter((id) => liveIds.has(id));
    const searchState = SearchStateSchema.safeParse(card.searchState);
    return resourceIds.length ? [{ messageId: card.messageId, resourceIds, ...(searchState.success ? { searchState: searchState.data } : {}) }] : [];
  });
  const result = await db.transaction(async (tx) => {
    const [newConversation] = await tx
      .insert(conversations)
      .values({
        id: input.handoffId,
        orderId: null,
        ownerUserId: req.actor!.id,
        marketId: market.id,
        kind: "AI",
        title: NEW_CONVERSATION_TITLE,
      })
      .onConflictDoNothing()
      .returning();
    const [conversation] = await tx
      .select()
      .from(conversations)
      .where(eq(conversations.id, input.handoffId))
      .for("update");
    if (
      !conversation ||
      conversation.ownerUserId !== req.actor!.id ||
      conversation.kind !== "AI" ||
      conversation.marketId !== market.id
    )
      throw fail(409, "تعذر ربط المحادثة بهذا الحساب أو السوق");

    const existingRows = await tx
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversation.id))
      .orderBy(messages.createdAt);
    // The restored guest draft's own note (below) is not part of the imported transcript.
    const existingHandoffRows = existingRows.filter(
      (row) => row.metadata.guestHandoffId === input.handoffId && row.metadata.restoredGuestDraft !== true,
    );
    let importedRows = existingHandoffRows;
    if (existingHandoffRows.length) {
      const matches =
        existingHandoffRows.length === safeMessages.length &&
        existingHandoffRows.every(
          (row, index) =>
            row.id === safeMessages[index]?.id &&
            row.actor === safeMessages[index]?.actor &&
            row.body === safeMessages[index]?.body &&
            row.senderId ===
              (safeMessages[index]?.actor === "USER"
                ? req.actor!.id
                : null),
        );
      if (!matches) throw fail(409, "سبق نقل سياق مختلف لهذه المحادثة");
    } else {
      if (!newConversation && existingRows.length)
        throw fail(409, "معرّف المحادثة مستخدم مسبقًا");
      if (safeMessages.length) {
        const conflictingIds = await tx
          .select({ id: messages.id })
          .from(messages)
          .where(inArray(messages.id, safeMessages.map((message) => message.id)));
        if (conflictingIds.length)
          throw fail(409, "سبق ربط بعض الرسائل بمحادثة أخرى");

        const baseTime = Date.now();
        const inserted = await tx
          .insert(messages)
          .values(
            safeMessages.map((message, index) => ({
              id: message.id,
              conversationId: conversation.id,
              senderId: message.actor === "USER" ? req.actor!.id : null,
              actor: message.actor,
              contentType: "TEXT",
              body: message.body,
              metadata: {
                guestHandoffId: input.handoffId,
                importedFromGuest: true,
              },
              createdAt: new Date(baseTime + index),
              updatedAt: new Date(baseTime + index),
            })),
          )
          .onConflictDoNothing()
          .returning();
        if (inserted.length !== safeMessages.length)
          throw fail(409, "تعذر نقل الرسائل دون تكرار");
        importedRows = inserted;

        for (const card of cards) {
          const resultSetId = randomUUID();
          // Earlier than anything this handoff adds after them: «الأول» means the listing the visitor chose, when there is one.
          const createdAt = new Date(baseTime - 60_000 + inserted.findIndex((row) => row.id === card.messageId));
          await tx.insert(aiResultSets).values({
            id: resultSetId,
            conversationId: conversation.id,
            marketId: market.id,
            messageId: card.messageId,
            query: card.searchState ?? { search: "", filters: [] },
            resourceIds: card.resourceIds,
            expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            createdAt,
          });
          await tx.insert(aiUiBlocks).values({
            id: randomUUID(),
            conversationId: conversation.id,
            messageId: card.messageId,
            blockType: "LISTING_RESULTS",
            version: 1,
            payload: { resultSetId, resourceIds: card.resourceIds, ...(card.searchState ? { searchState: card.searchState } : {}) },
            ordinal: 0,
            createdAt,
          });
        }

        const firstUserMessage = safeMessages.find(
          (message) => message.actor === "USER",
        );
        await tx
          .update(conversations)
          .set({
            ...(firstUserMessage
              ? { title: conversationTitle(firstUserMessage.body) }
              : {}),
            updatedAt: inserted.at(-1)!.createdAt,
          })
          .where(eq(conversations.id, conversation.id));
      }
    }

    // Guest-first (G1): the guest's listing draft comes back as the same draft, for the seller's
    // own review; nothing is published (publishing still needs «انشره» and an explicit «نعم»).
    if (input.draft) {
      const payload = await guestDraftBlockPayload(input.draft, input.handoffId);
      if (!payload) throw fail(400, "مسودة الإعلان غير صالحة؛ لم أنقلها.");
      const [restored] = await tx
        .select({ id: aiUiBlocks.id })
        .from(aiUiBlocks)
        .where(and(eq(aiUiBlocks.conversationId, conversation.id), sql`${aiUiBlocks.payload} ->> 'guestHandoffId' = ${input.handoffId}`))
        .limit(1);
      if (!restored) {
        const [draftMessage] = await tx
          .insert(messages)
          .values({
            id: randomUUID(),
            conversationId: conversation.id,
            senderId: null,
            actor: "ASSISTANT",
            contentType: "TEXT",
            body: "هذه مسودة إعلانك كما جهّزتها قبل التسجيل. راجعها وعدّلها؛ لن تُنشر قبل أن تؤكد النشر بنفسك.",
            metadata: { guestHandoffId: input.handoffId, restoredGuestDraft: true },
          })
          .returning();
        await tx.insert(aiUiBlocks).values({
          id: randomUUID(),
          conversationId: conversation.id,
          messageId: draftMessage!.id,
          blockType: "SURFACE",
          version: 1,
          payload,
          ordinal: 0,
        });
      }
    }

    let continuationRow:
      | (typeof messages.$inferSelect)
      | undefined;
    if (input.continuation) {
      [continuationRow] = await tx
        .select()
        .from(messages)
        .where(eq(messages.id, input.continuation.messageId))
        .limit(1);
      if (
        continuationRow &&
        (continuationRow.conversationId !== conversation.id ||
          continuationRow.senderId !== req.actor!.id ||
          continuationRow.actor !== "USER" ||
          continuationRow.body !== input.continuation.body)
      )
        throw fail(409, "تعذر استئناف الرسالة بأمان");
    }

    if (continuationListing) {
      const continuationOrdinal = input.continuation ? parseCommandNumbers(input.continuation.body).ordinal : undefined;
      const [existingContext] = await tx
        .select()
        .from(aiResultSets)
        .where(eq(aiResultSets.id, input.handoffId))
        .limit(1);
      if (existingContext) {
        if (
          existingContext.conversationId !== conversation.id ||
          existingContext.marketId !== market.id ||
          JSON.stringify(existingContext.resourceIds) !==
            JSON.stringify([continuationListing.id])
        )
          throw fail(409, "سبق ربط سياق إعلان مختلف بهذه المحادثة");
      } else {
        let contextMessage = importedRows.at(-1);
        if (!contextMessage || contextMessage.actor !== "ASSISTANT") {
          [contextMessage] = await tx
            .insert(messages)
            .values({
              id: randomUUID(),
              conversationId: conversation.id,
              senderId: null,
              actor: "ASSISTANT",
              contentType: "TEXT",
              body: `الإعلان المحدد: ${continuationListing.title}`,
              metadata: { guestHandoffId: input.handoffId, restoredListingContext: true },
            })
            .returning();
        }
        const searchState = {
          search: String(continuationListing.title ?? ""),
          ...(continuationListing.categoryId
            ? { categoryId: continuationListing.categoryId }
            : {}),
          filters: [],
        };
        await tx.insert(aiResultSets).values({
          id: input.handoffId,
          conversationId: conversation.id,
          marketId: market.id,
          messageId: contextMessage!.id,
          query: { ...searchState, ...(continuationOrdinal ? { restoredOrdinal: continuationOrdinal } : {}) },
          resourceIds: [continuationListing.id],
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        });
        await tx.insert(aiUiBlocks).values({
          id: randomUUID(),
          conversationId: conversation.id,
          messageId: contextMessage!.id,
          blockType: "LISTING_RESULTS",
          version: 1,
          payload: {
            resultSetId: input.handoffId,
            resourceIds: [continuationListing.id],
            searchState,
            presentation: "DETAILS",
          },
          ordinal: 0,
        });
      }
    }

    const [currentConversation] = await tx
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversation.id));
    return {
      created: Boolean(newConversation),
      conversation: currentConversation ?? conversation,
      messages: importedRows,
      continuationStatus: handoffContinuationStatus(continuationRow),
    };
  });
  const blocksByMessage = cards.length
    ? await freshBlocksForConversation(
        result.conversation.id,
        market,
        await db.select().from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, result.conversation.id)).orderBy(aiUiBlocks.ordinal),
        req.actor!.id,
      )
    : new Map<string, any[]>();

  res
    .status(result.created ? 201 : 200)
    .json(
      CreateAiGuestHandoffResponse.parse({
        conversation: conversationView(result.conversation),
        messages: result.messages.map((row) => ({
          id: row.id,
          actor: row.actor,
          body: row.body,
          createdAt: row.createdAt.toISOString(),
          blocks: blocksByMessage.get(row.id) ?? [],
        })),
        continuationStatus: result.continuationStatus,
      }),
    );
});

router.get("/ai/conversations", requireAuth, async (req, res) => {
  if (!enabled()) throw fail(404, "هذه الميزة غير متاحة");
  const rows = await db
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.ownerUserId, req.actor!.id),
        eq(conversations.kind, "AI"),
      ),
    )
    .orderBy(desc(conversations.updatedAt))
    .limit(100);
  res.json(GetAiConversationsResponse.parse(rows.map(conversationView)));
});

/**
 * B1: what the signed-in user left unfinished, so returning to Jassim can offer to continue it.
 * Read-only and derived from the rows that already hold each operation (no operations table):
 * a listing draft the draft engine would still resume (resumableDraftPayload: neither published
 * nor cancelled, even after side questions), and a review still awaiting the owner's confirmation under the same rule that the
 * confirmation itself applies (pendingActionLapsed). Only the actor's own recent conversations.
 */
router.get("/ai/unfinished", requireAuth, async (req, res) => {
  if (!enabled()) throw fail(404, "هذه الميزة غير متاحة");
  const recent = await db
    .select({ id: conversations.id, title: conversations.title, updatedAt: conversations.updatedAt })
    .from(conversations)
    .where(and(eq(conversations.ownerUserId, req.actor!.id), eq(conversations.kind, "AI")))
    .orderBy(desc(conversations.updatedAt))
    .limit(10);
  const items: { conversationId: string; kind: "LISTING_DRAFT" | "PENDING_REVIEW"; title: string }[] = [];
  for (const conversation of recent) {
    if (items.length >= 3) break;
    // The same rule the draft engine uses to resume a draft after a side question.
    const payload = (await resumableDraftPayload(conversation.id)) as { draft?: { title?: unknown } | null } | undefined;
    if (payload?.draft) {
      const title = typeof payload.draft.title === "string" && payload.draft.title.trim() ? payload.draft.title.trim().slice(0, 80) : "إعلان";
      items.push({ conversationId: conversation.id, kind: "LISTING_DRAFT", title });
      continue;
    }
    const pending = await db
      .select({ id: aiResultSets.id, conversationId: aiResultSets.conversationId, expiresAt: aiResultSets.expiresAt })
      .from(aiResultSets)
      .where(and(
        eq(aiResultSets.conversationId, conversation.id),
        sql`${aiResultSets.query} ->> 'kind' = 'ACTION'`,
        sql`${aiResultSets.query} ->> 'status' = 'PENDING'`,
        sql`${aiResultSets.query} ->> 'ownerId' = ${req.actor!.id}`,
      ))
      .orderBy(desc(aiResultSets.createdAt))
      .limit(1);
    if (pending[0] && !(await pendingActionLapsed(pending[0])))
      items.push({ conversationId: conversation.id, kind: "PENDING_REVIEW", title: (conversation.title ?? "").slice(0, 80) || "مراجعة" });
  }
  res.setHeader("Cache-Control", "no-store");
  res.json(GetAiUnfinishedResponse.parse({ items }));
});

router.get("/ai/conversations/:id", requireAuth, async (req, res) => {
  if (!enabled()) throw fail(404, "هذه الميزة غير متاحة");
  const { id } = requestData(GetAiConversationParams, req.params);
  const { conversation, market } = await ownedConversation(req, id);
  const [messageRows, blockRows] = await Promise.all([
    db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversation.id))
      .orderBy(messages.createdAt),
    db
      .select()
      .from(aiUiBlocks)
      .where(eq(aiUiBlocks.conversationId, conversation.id))
      .orderBy(aiUiBlocks.ordinal),
  ]);
  const blocksByMessage = await freshBlocksForConversation(
    conversation.id,
    market,
    blockRows,
    req.actor!.id,
  );
  // Stored receipts are only ledger ids: each read re-derives the current status, and shows only
  // this viewer's actions in this conversation. One batched ledger read serves the whole history,
  // so opening a long conversation costs a constant number of queries instead of one per action.
  const receiptIdsByMessage = messageRows.map((row) => {
    const stored = (row.metadata as { actionReceipts?: { actionId?: unknown }[] } | null)?.actionReceipts;
    return row.actor === "ASSISTANT" && Array.isArray(stored)
      ? receiptIdsOf(stored.map((item) => String(item?.actionId)))
      : [];
  });
  const receiptsById = await receiptViewsByIds(
    { actorId: req.actor!.id, conversationId: conversation.id },
    receiptIdsByMessage.flat(),
  );
  res.json(
    GetAiConversationResponse.parse({
      conversation: conversationView(conversation),
      messages: messageRows.map((row, index) => {
        const actionReceipts = receiptIdsByMessage[index]!
          .map((actionId) => receiptsById.get(actionId))
          .filter((receipt): receipt is NonNullable<typeof receipt> => receipt !== undefined);
        return {
          id: row.id,
          actor: row.actor,
          body: row.actor === "ASSISTANT" ? withoutEndedTrialLinks(row.body, row.createdAt) : row.body,
          createdAt: row.createdAt.toISOString(),
          blocks: blocksByMessage.get(row.id) ?? [],
          ...(row.actor === "USER" && ["pending", "completed", "failed", "uncertain"].includes(String(row.metadata.turnStatus))
            ? { turnStatus: row.metadata.turnStatus } : {}),
          ...(row.actor === "USER" && typeof row.metadata.fromCard === "string" ? { fromCard: row.metadata.fromCard } : {}),
          ...(row.actor === "ASSISTANT" && typeof row.metadata.replyToMessageId === "string"
            ? { replyToMessageId: row.metadata.replyToMessageId } : {}),
          ...(actionReceipts.length ? { actionReceipts } : {}),
        };
      }),
    }),
  );
});

router.get("/ai/learning-history", requireAuth, async (req, res) => {
  const rows = await db
    .select({
      id: tutorialLearningEvents.id,
      tutorialId: tutorialLearningEvents.tutorialId,
      eventType: tutorialLearningEvents.eventType,
      milestonePercent: tutorialLearningEvents.milestonePercent,
      currentTimeSeconds: tutorialLearningEvents.currentTimeSeconds,
      createdAt: tutorialLearningEvents.createdAt,
    })
    .from(tutorialLearningEvents)
    .where(eq(tutorialLearningEvents.userId, req.actor!.id))
    .orderBy(desc(tutorialLearningEvents.createdAt))
    .limit(100);
  res.json(TutorialLearningEventsResponseSchema.parse(rows.map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
  }))));
});

router.post("/ai/learning-history", requireAuth, async (req, res) => {
  const body = TutorialLearningEventInputSchema.parse(req.body);
  const [event] = await db
    .insert(tutorialLearningEvents)
    .values({
      id: randomUUID(),
      userId: req.actor!.id,
      idempotencyKey: body.idempotencyKey,
      tutorialId: body.tutorialId,
      eventType: body.eventType,
      milestonePercent: body.milestonePercent ?? null,
      currentTimeSeconds: body.currentTimeSeconds ?? null,
    })
    .onConflictDoNothing({
      target: [tutorialLearningEvents.userId, tutorialLearningEvents.idempotencyKey],
    })
    .returning({
      id: tutorialLearningEvents.id,
      tutorialId: tutorialLearningEvents.tutorialId,
      eventType: tutorialLearningEvents.eventType,
      milestonePercent: tutorialLearningEvents.milestonePercent,
      currentTimeSeconds: tutorialLearningEvents.currentTimeSeconds,
      createdAt: tutorialLearningEvents.createdAt,
    });
  if (event) {
    res.status(201).json(TutorialLearningEventSchema.parse({
      ...event,
      createdAt: event.createdAt.toISOString(),
    }));
    return;
  }
  const [existing] = await db
    .select({
      id: tutorialLearningEvents.id,
      tutorialId: tutorialLearningEvents.tutorialId,
      eventType: tutorialLearningEvents.eventType,
      milestonePercent: tutorialLearningEvents.milestonePercent,
      currentTimeSeconds: tutorialLearningEvents.currentTimeSeconds,
      createdAt: tutorialLearningEvents.createdAt,
    })
    .from(tutorialLearningEvents)
    .where(and(
      eq(tutorialLearningEvents.userId, req.actor!.id),
      eq(tutorialLearningEvents.idempotencyKey, body.idempotencyKey),
    ))
    .limit(1);
  if (!existing) throw fail(409, "تعذر حفظ سجل التعلم.");
  res.json(TutorialLearningEventSchema.parse({
    ...existing,
    createdAt: existing.createdAt.toISOString(),
  }));
});

// A rename is the owner's label only: it never reorders the history (updatedAt is kept) and
// turns never overwrite it, because automatic titles apply only to «محادثة جديدة».
router.patch("/ai/conversations/:id", requireAuth, async (req, res): Promise<void> => {
  if (!enabled()) throw fail(404, "هذه الميزة غير متاحة");
  const { id } = requestData(GetAiConversationParams, req.params);
  const { title: raw } = requestData(RenameAiConversationBody, req.body);
  const title = raw.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/gu, " ").trim();
  if (!title) throw fail(400, "اكتب عنوانًا للمحادثة.");
  const [renamed] = await db
    .update(conversations)
    .set({ title })
    .where(and(eq(conversations.id, id), eq(conversations.ownerUserId, req.actor!.id), eq(conversations.kind, "AI")))
    .returning();
  if (!renamed) {
    res.status(404).json({ error: "المحادثة غير موجودة" });
    return;
  }
  res.json(RenameAiConversationResponse.parse(conversationView(renamed)));
});

router.delete(
  "/ai/conversations/:id",
  requireAuth,
  async (req, res): Promise<void> => {
    if (!enabled()) throw fail(404, "هذه الميزة غير متاحة");
    const { id } = requestData(GetAiConversationParams, req.params);
    const deleted = await db.transaction(async (tx) => {
      const [conversation] = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.id, id),
            eq(conversations.ownerUserId, req.actor!.id),
            eq(conversations.kind, "AI"),
          ),
        )
        .for("update")
        .limit(1);
      if (!conversation) return false;

      await tx
        .delete(messages)
        .where(eq(messages.conversationId, conversation.id));
      const [removed] = await tx
        .delete(conversations)
        .where(
          and(
            eq(conversations.id, conversation.id),
            eq(conversations.ownerUserId, req.actor!.id),
            eq(conversations.kind, "AI"),
          ),
        )
        .returning({ id: conversations.id });
      return Boolean(removed);
    });

    if (!deleted) {
      res.status(404).json({ error: "المحادثة غير موجودة" });
      return;
    }
    res.sendStatus(204);
  },
);

router.post(
  "/ai/conversations/:id/actions/add-to-cart",
  requireAuth,
  async (req, res): Promise<void> => {
    if (!enabled()) {
      res.status(404).json({ message: "هذه الميزة غير متاحة" });
      return;
    }
    const { id } = requestData(SendAiConversationTurnParams, req.params);
    const { conversation, market } = await ownedConversation(req, id);
    const action = requestData(AddAiListingToCartBody, req.body);
    let execution: Awaited<ReturnType<typeof executeRegisteredTool>>;
    try {
      execution = await executeRegisteredTool(
        "addToCart",
        JSON.stringify({
          resultSetId: action.resultSetId,
          resourceId: action.resourceId,
          quantity: 1,
          cardReceipt: true,
        }),
        {
          conversationId: conversation.id,
          market,
          actorId: req.actor!.id,
        },
      );
    } catch (cause) {
      if (cause instanceof ToolRejectedError) {
        res.status(409).json({ message: cause.message });
        return;
      }
      throw cause;
    }

    if (
      execution.result.kind !== "SURFACE" ||
      execution.result.surface !== "CART"
    )
      throw fail(500, "تعذر تأكيد إضافة العرض إلى السلة");

    // The card's receipt (and its single cart effect) is written exactly once by the tool;
    // repeated taps, retries, reloads and a second session all read this stored row back.
    const receipt = await findCardAddReceipt({
      conversationId: conversation.id,
      resultSetId: action.resultSetId,
      listingId: action.resourceId,
    });
    if (!receipt) throw fail(500, "تعذر تأكيد إضافة العرض إلى السلة");

    res.json(
      AddAiListingToCartResponse.parse({
        assistantMessage: {
          id: receipt.id,
          actor: "ASSISTANT",
          body: receipt.body,
          createdAt: receipt.createdAt.toISOString(),
          blocks: [
            SurfaceBlock.parse({
              type: "SURFACE",
              version: 1,
              payload: {
                ...receipt.block,
                card: buildCardEnvelope({
                  conversationId: conversation.id,
                  marketId: market.id,
                  currency: market.currencyCode,
                  token: String(receipt.block.surface ?? ""),
                  resultSetId: String(receipt.block.resultSetId ?? ""),
                  payload: receipt.block,
                  sourceTimestamp: receipt.createdAt,
                  // The cart receipt was written and read back by this request.
                  data: { freshness: "LIVE", retrievedAt: new Date() },
                }) ?? undefined,
              },
            }),
          ],
        },
      }),
    );
  },
);

router.post(
  "/ai/conversations/:id/control-actions/:resultSetId/acknowledgement",
  requireAuth,
  async (req, res): Promise<void> => {
    if (!enabled()) {
      res.status(404).json({ message: "هذه الميزة غير متاحة" });
      return;
    }
    const { id, resultSetId } = requestData(AcknowledgeAiControlActionParams, req.params);
    const { conversation } = await ownedConversation(req, id);
    const { status } = requestData(AcknowledgeAiControlActionBody, req.body);
    const recorded = await acknowledgeClientAction({ conversationId: conversation.id, resultSetId, actorId: req.actor!.id, status });
    res.json(AcknowledgeAiControlActionResponse.parse(recorded));
  },
);

router.post(
  "/ai/listing-management-previews/:id/action",
  requireAuth,
  async (req, res): Promise<void> => {
    if (!enabled()) {
      res.status(404).json({ message: "هذه الميزة غير متاحة" });
      return;
    }
    const { id } = requestData(
      ApplyAiListingManagementPreviewParams,
      req.params,
    );
    const action = requestData(
      ApplyAiListingManagementPreviewBody,
      req.body,
    );
    const market = await marketFor(req);
    const result = await applyListingPreviewAction({
      previewId: id,
      ownerId: req.actor!.id,
      market,
      action: action.action,
    });
    res.json(ApplyAiListingManagementPreviewResponse.parse(result));
  },
);

// Promotion review/cancel cards: the same authority as typing «تأكيد» or «إلغاء».
// C2 step 3: a draft card's edits run through the chat's draft code; the new draft card and its
// reply are stored like a chat reply, inside the gateway's transaction.
registerDraftActionHandler(async ({ tx, conversationId, market, actorId, event, latest, nextSeq, stamp }) => {
  const outcome = await applyDraftCardEdits({
    conversationId, actorId, market, previous: latest.payload as Record<string, unknown>, edits: event.edits ?? [],
    verifyPhotos: (paths) => validateListingPhotoPathsForOwner(paths, actorId),
  });
  if (outcome.status === "REJECTED") return outcome;
  const payload = { ...outcome.payload, resultSetId: randomUUID() };
  const block = SurfaceBlock.parse({
    type: "SURFACE", version: 1,
    payload: {
      ...payload,
      card: buildCardEnvelope({
        conversationId, marketId: market.id, currency: market.currencyCode, token: "SELL",
        resultSetId: payload.resultSetId, taskId: draftTaskId(conversationId), taskSeq: nextSeq,
        payload, sourceTimestamp: new Date(),
        // The draft was just rebuilt from the stored draft and the card's edits.
        data: { freshness: "LIVE", retrievedAt: new Date() },
      }) ?? undefined,
    },
  });
  const messageId = randomUUID();
  await tx.insert(messages).values({ id: messageId, conversationId, actor: "ASSISTANT", body: outcome.prompt, contentType: "TEXT", metadata: stamp });
  await tx.insert(aiUiBlocks).values({ id: randomUUID(), conversationId, messageId, blockType: "SURFACE", version: 1, ordinal: 0, payload: block.payload as Record<string, unknown> });
  return { status: "APPLIED", message: outcome.prompt };
});

// C2: the one gate for card events (chat and card share the task's version; stale is refused).
router.post("/ai/conversations/:id/card-actions", requireAuth, async (req, res) => {
  const event = parseCardActionEvent(req.body);
  if (!event) throw fail(400, "بيانات الطلب غير صالحة");
  const { conversation, market } = await ownedConversation(req, String(req.params.id));
  const result = await handleCardAction({ actorId: req.actor!.id, conversationId: conversation.id, market, event });
  const status = result.status === "APPLIED" ? 200 : result.status === "STALE" ? 409
    : result.reason === "NOT_FOUND" ? 404 : result.reason === "FORBIDDEN" ? 403 : 422;
  res.status(status).json(result);
});

router.post("/ai/promotion-actions/:id/action", requireAuth, async (req, res) => {
  if (!enabled()) throw fail(404, "هذه الميزة غير متاحة");
  const { id } = requestData(ApplyAiEmploymentActionParams, req.params);
  const { action } = requestData(ApplyAiEmploymentActionBody, req.body);
  const market = await marketFor(req);
  const outcome = await applyPromotionAction({
    actionId: id,
    actorId: req.actor!.id,
    market,
    decision: action,
  });
  res.json(
    ApplyAiPromotionActionResponse.parse({
      status: outcome.status,
      message: outcome.message,
      ...(outcome.promotionId ? { promotionId: outcome.promotionId } : {}),
    }),
  );
});

// The same authority as a conversational «نعم»: one exact pending action, owner only.
router.post("/ai/employment-actions/:id/action", requireAuth, async (req, res) => {
  if (!enabled()) throw fail(404, "هذه الميزة غير متاحة");
  const { id } = requestData(ApplyAiEmploymentActionParams, req.params);
  const { action } = requestData(ApplyAiEmploymentActionBody, req.body);
  const market = await marketFor(req);
  const outcome = await applyEmploymentAction({
    actionId: id,
    actorId: req.actor!.id,
    market,
    decision: action,
  });
  res.json(
    ApplyAiEmploymentActionResponse.parse({
      status: outcome.status,
      message: outcome.message,
    }),
  );
});

// G-06: the composer's Stop. Only the caller's own in-flight turn in their own conversation;
// the turn ends as failed (retryable with the same message id) and its usage settles as CANCELLED.
router.post("/ai/conversations/:id/turns/:messageId/cancel", requireAuth, async (req, res) => {
  if (!enabled()) throw fail(404, "هذه الميزة غير متاحة");
  const { id } = requestData(SendAiConversationTurnParams, { id: req.params.id });
  const messageId = String(req.params.messageId ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(messageId)) throw fail(400, "معرّف الرسالة غير صالح");
  const { conversation } = await ownedConversation(req, id);
  res.json({ cancelled: cancelTurn({ turnId: messageId, actorId: req.actor!.id, conversationId: conversation.id }) });
});

router.post("/ai/conversations/:id/turns", requireAuth, async (req, res) => {
  if (!enabled()) throw fail(404, "هذه الميزة غير متاحة");
  const { id } = requestData(SendAiConversationTurnParams, req.params);
  const { conversation, market } = await ownedConversation(req, id);
  const input = requestData(SendAiConversationTurnBody, req.body);
  const message = input.message.trim();
  if (!message) throw fail(400, "أدخل رسالة قبل الإرسال");
  const attachedPaths = input.imageObjectPaths ?? [];
  // A chat video travels in the same attachment list; its own prefix decides. One per message,
  // never mixed with photos, owner and content verified; it is stored, not sent to any model.
  const videoObjectPaths = attachedPaths.filter(isChatVideoPath);
  if (videoObjectPaths.length > MAX_CHAT_VIDEOS) throw fail(400, "أرسل فيديو واحدًا في كل رسالة.");
  if (videoObjectPaths.length && videoObjectPaths.length !== attachedPaths.length)
    throw fail(400, "لا يمكن إرسال فيديو مع صور في الرسالة نفسها.");
  for (const path of videoObjectPaths) await verifyChatVideo(path, req.actor!.id);
  const imageObjectPaths = videoObjectPaths.length ? [] : attachedPaths;
  // A buyer's private search photo and a seller's listing photo are different things: the path
  // prefix decides, and one message never mixes them.
  const visualPaths = imageObjectPaths.filter(isVisualSearchPath);
  if (visualPaths.length && visualPaths.length !== imageObjectPaths.length)
    throw fail(400, "لا يمكن خلط صورة البحث بصور الإعلان في رسالة واحدة.");
  if (visualPaths.length > MAX_VISUAL_SEARCH_IMAGES) throw fail(400, "أرسل صورة واحدة للبحث في كل رسالة.");
  const visualImage = visualPaths.length ? await loadVisualSearchImage(visualPaths[0]!, req.actor!.id) : undefined;
  if (!visualImage) await validateListingPhotoPathsForOwner(imageObjectPaths, req.actor!.id);
  if ((input.location === undefined) !== (input.locationRequestId === undefined))
    throw fail(400, "بيانات الموقع غير صالحة");
  if (input.location && imageObjectPaths.length)
    throw fail(400, "لا يمكن إرسال صور مع الموقع في الرسالة نفسها");
  // Retries compare a digest; the message metadata never stores the location itself.
  const locationDigest = input.location
    ? createHmac("sha256", LOCATION_DIGEST_KEY).update(JSON.stringify([input.locationRequestId, input.location])).digest("hex")
    : undefined;
  if (input.location && videoObjectPaths.length) throw fail(400, "لا يمكن إرسال فيديو مع الموقع في الرسالة نفسها");
  const modelPreference = input.modelPreference ?? "DEFAULT";
  const turnMetadata = { imageObjectPaths, modelPreference, ...(videoObjectPaths.length ? { videoObjectPaths } : {}), ...(locationDigest ? { locationDigest } : {}), ...(input.fromCard ? { fromCard: input.fromCard } : {}) };
  const turnId = randomUUID();
  startCallLedger();
  // Phase 8: how long the user waited, kept with the message so reports need no extra table.
  const turnStartedAt = Date.now();
  let firstTextAt: number | undefined;
  const turnTiming = () => {
    const now = Date.now();
    return { tool: toolName, firstMs: (firstTextAt ?? now) - turnStartedAt, totalMs: now - turnStartedAt };
  };
  const userMessageId = input.clientMessageId ?? randomUUID();
  let createdAt = new Date();
  let modelToolContinuation: unknown;
  const title =
    conversation.title === NEW_CONVERSATION_TITLE
      ? conversationTitle(redactListingContactPhone(message))
      : conversation.title;
  await db.transaction(async (tx) => {
    const [inserted] = await tx.insert(messages).values({
      id: userMessageId,
      conversationId: conversation.id,
      senderId: req.actor!.id,
      body: message,
      actor: "USER",
      contentType: "TEXT",
      metadata: { turnStatus: "pending", ...turnMetadata },
    }).onConflictDoNothing().returning();
    if (!inserted) {
      const [existing] = await tx.select().from(messages).where(and(eq(messages.id, userMessageId), eq(messages.conversationId, conversation.id), eq(messages.senderId, req.actor!.id), eq(messages.actor, "USER")));
      if (!existing || existing.body !== message) throw fail(409, "تعذر إعادة هذه الرسالة. حدّث المحادثة ثم حاول مرة أخرى.");
      const existingImagePaths = Array.isArray(existing.metadata.imageObjectPaths)
        ? existing.metadata.imageObjectPaths
        : [];
      if (JSON.stringify(existingImagePaths) !== JSON.stringify(imageObjectPaths))
        throw fail(409, "لا يمكن تغيير الصور عند إعادة المحاولة. حدّث المحادثة ثم أرسل رسالة جديدة.");
      if (existing.metadata.locationDigest !== locationDigest)
        throw fail(409, "لا يمكن تغيير الموقع عند إعادة المحاولة. شارك الموقع من جديد.");
      if ((existing.metadata.modelPreference ?? "DEFAULT") !== modelPreference)
        throw fail(409, "لا يمكن تغيير اختيار النموذج عند إعادة المحاولة. أعد إرسال رسالة جديدة.");
      const [latest] = await tx.select({ id: messages.id }).from(messages).where(eq(messages.conversationId, conversation.id)).orderBy(desc(messages.createdAt)).limit(1);
      const rawContinuation = existing.metadata.modelToolContinuation;
      const hasContinuation = Boolean(rawContinuation && typeof rawContinuation === "object" && !Array.isArray(rawContinuation));
      const continuationResumeCount =
        hasContinuation && Number.isInteger((rawContinuation as Record<string, unknown>).resumeCount)
          ? Number((rawContinuation as Record<string, unknown>).resumeCount)
          : 0;
      const canResume = hasContinuation && continuationResumeCount < 5;
      const staleReadOnlyTurn =
        existing.metadata.turnStatus === "pending" &&
        Date.now() - existing.createdAt.getTime() >= 60_000 &&
        canResume;
      const failedTurnCanRetry =
        existing.metadata.turnStatus === "failed" &&
        (!hasContinuation || canResume);
      if ((!failedTurnCanRetry && !staleReadOnlyTurn) || latest?.id !== existing.id)
        throw fail(409, "هذه الرسالة قيد المعالجة أو اكتملت بالفعل. حدّث المحادثة قبل متابعة الإجراء.");
      // Atomic claim: simultaneous retries cannot execute the same turn twice.
      const claimedMetadata: Record<string, unknown> = { turnStatus: "pending", ...turnMetadata };
      if (hasContinuation && canResume) {
        modelToolContinuation = {
          ...(rawContinuation as Record<string, unknown>),
          resumeCount: continuationResumeCount + 1,
        };
        claimedMetadata.modelToolContinuation = modelToolContinuation;
      }
      const [claimed] = await tx.update(messages).set({ metadata: claimedMetadata }).where(and(eq(messages.id, existing.id), eq(messages.metadata, existing.metadata))).returning();
      if (!claimed) throw fail(409, "هذه الرسالة قيد المعالجة. انتظر قليلًا ثم حدّث المحادثة.");
      createdAt = existing.createdAt;
    } else { createdAt = inserted.createdAt; }
    await tx
      .update(conversations)
      .set({ title, updatedAt: createdAt })
      .where(eq(conversations.id, conversation.id));
  });

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  send(res, { type: "status", stage: "understanding" });

  let toolName = "unknown";
  // Photo search reuses the one conversation runtime: the photo becomes search words, the
  // canonical search (and eligible Connect providers) finds real listings, and labels are
  // computed from those persisted listings. No model text becomes an offer.
  let runtimeMessage = message;
  let visualAnalysis: VisualAnalysis | undefined;
  let visualNotice = videoObjectPaths.length
    ? "أرفقتُ الفيديو بالمحادثة وهو محفوظ لك بشكل خاص. فهم محتوى الفيديو غير مفعّل بعد، فلم أستنتج منه شيئًا؛ صف لي ما فيه إن أردت."
    : "";
  let imageUnderstanding: { answer: string; status: "ANALYZED" | "UNAVAILABLE"; document?: VisualAnalysis["document"] } | undefined;
  // A picture sent without words is not assumed to be a product: Jassim asks what to do with it
  // (no vision call is spent on a guess).
  // Deal thread PR-3: «أرسل له هذه الصورة» sends the photo into the deal conversation after a local
  // check and a review; it is not a photo search, so no vision model is called.
  const dealPhotoPath = visualImage && isDealPhotoCommand(message) ? visualImage.objectPath : undefined;
  if (dealPhotoPath) {
    // handled by the inquiry authority inside the turn
  } else if (visualImage && isNeutralAttachmentMessage(message)) {
    imageUnderstanding = { status: "UNAVAILABLE", answer: NEUTRAL_ATTACHMENT_QUESTION };
  } else if (visualImage && unavailableCapability(message)) {
    imageUnderstanding = { status: "UNAVAILABLE", answer: unavailableCapability(message)!.answer };
  } else if (visualImage) {
    const visionCalls: AiCallRecord[] = [];
    const question = isImageQuestion(message);
    const analyzer = (req.app.locals.visualAnalyzer as VisualAnalyzer | undefined) ?? createVisualAnalyzer(process.env, fetch, (call) => visionCalls.push(call));
    // An analyzer that throws is an unavailable provider, never a failed turn or an invented answer.
    // A paid vision call holds money under the global AI cap first; a refused hold is an
    // unavailable provider (honest answer), never an unmetered call. Injected test analyzers skip it.
    const metered = !req.app.locals.visualAnalyzer;
    const policy = metered ? (await getCommercialPolicy(market.id)).aiUsage : undefined;
    const expectedModel = visionModel();
    const reserved = policy && policy.spend.global.limitMicros !== null && expectedModel
      ? await reserveAiUsage({owner:{kind:"USER",userId:req.actor!.id,market},resource:"IMAGE_UNDERSTANDING",idempotencyKey:`vision:${conversation.id}:${userMessageId}`,expectedModel}) : undefined;
    const analyzed: Awaited<ReturnType<VisualAnalyzer["analyze"]>> = metered && !reserved?.ok
      ? { status: "BLOCKED_PROVIDER", reason: "NO_IMAGE_MODEL" }
      : await analyzer.analyze(visualImage, message, question ? (isDocumentQuestion(message) ? "DOCUMENT" : "QUESTION") : "SEARCH").catch(() => ({ status: "FAILED" as const, reason: "ANALYZER_ERROR" }));
    if (reserved?.ok) {
      const reported=visionCalls.length>0 && visionCalls.every(call=>Number.isInteger(call.inputTokens)&&Number.isInteger(call.outputTokens));
      await settleAiUsage(reserved.reservation.id,{outcome:analyzed.status==="ANALYZED" && (!question||Boolean(analyzed.analysis.answer)) ? "SUCCESS" : "PROVIDER_FAILED",providerCalls:visionCalls.length,calls:visionCalls,...(reported?{inputTokens:visionCalls.reduce((n,c)=>n+c.inputTokens!,0),outputTokens:visionCalls.reduce((n,c)=>n+c.outputTokens!,0)}:{})}).catch(()=>{
        req.log.error({event:"vision_usage_settlement_failed",reservationId:reserved.reservation.id},"Vision usage settlement failed; reservation retained for reconciliation");
      });
    }
    if (question) {
      imageUnderstanding = analyzed.status === "ANALYZED" && analyzed.analysis.answer
        ? { status: "ANALYZED", answer: analyzed.analysis.answer, ...(analyzed.analysis.document && isDocumentQuestion(message) ? { document: analyzed.analysis.document } : {}) }
        : { status: "UNAVAILABLE", answer: analyzed.status === "ANALYZED" && !analyzed.analysis.isProduct
          ? "لا تبدو الصورة لمنتج. لم يقدم مزود الصور شرحًا كافيًا لسؤالك، فلم أفترض تفاصيل. صف ما يظهر فيها بالكلمات وسأساعدك."
          : "تعذر تحليل الصورة الآن، فلم أستنتج منها شيئًا. صف ما يظهر فيها بالكلمات وسأساعدك." };
    } else if (analyzed.status === "ANALYZED" && analyzed.analysis.isProduct && visualSearchTerms(analyzed.analysis)) {
      visualAnalysis = analyzed.analysis;
      // «…عند الشركاء»: the same canonical Connect partner search, which honours participation modes.
      runtimeMessage = /(?:لدى|عند)\s+الشركاء|الشركاء|connect/iu.test(message)
        ? `ابحث لدى الشركاء عن ${visualSearchTerms(analyzed.analysis).slice(0, 110)}`
        : `ابحث عن ${visualSearchTerms(analyzed.analysis)}`;
      visualNotice = `من الصورة فهمت: ${[analyzed.analysis.brand, analyzed.analysis.model, analyzed.analysis.category, analyzed.analysis.color].filter(Boolean).join(" ")}. التطابق محسوب من بيانات العروض المنشورة.`;
    } else
      visualNotice = analyzed.status === "ANALYZED"
        ? "لا تبدو الصورة لمنتج. التقط صورة للمنتج نفسه أو صفه بكلمات."
        : "تعذر تحليل الصورة الآن، فلم أستنتج منها شيئًا. صف المنتج بكلمات (النوع، الماركة، اللون) وسأبحث لك.";
  }
  try {
    // Receipts are the ledger rows this turn opened or settled (stamped through the turn
    // context), read by the server; no handler claims them.
    // The card the user has in view, as its opaque reference; only a claim until resolveReference
    // checks it against this conversation, owner, market and the stored result set.
    const surfaceReference = parseCardReferenceToken(input.surfaceRef);
    // A business profile opened earlier in this request or call counts from this turn on.
    const runTurn = (turnMessage: string) => withPriceViewer(req.actor!.id, () => runInTurn(userMessageId, () => withTurnReadMemo(() => withTurnText(turnMessage, () => withSpokenTurn(input.spoken === true, () => executeAiConversationTurn(
      {
        conversationId: conversation.id,
        currentMessageId: userMessageId,
        modelToolContinuation,
        message: turnMessage,
        market,
          actorId: req.actor!.id,
        imageObjectPaths: visualImage ? [] : imageObjectPaths,
        ...(imageUnderstanding ? { imageUnderstanding } : {}),
        ...(dealPhotoPath ? { dealPhotoPath } : {}),
        reasoningEffort: input.reasoningEffort,
        modelPreference,
        location: input.location,
        locationRequestId: input.locationRequestId,
      },
      {
        photoSuggestionProvider: req.app.locals.listingPhotoSuggestionProvider as ListingPhotoSuggestionProvider | undefined,
        listingEditExtractor: req.app.locals.listingEditExtractor as ListingEditExtractor | undefined,
        modelGateway: req.app.locals.conversationModelGateway as ConversationModelGateway | undefined,
        domainSearchProviders: req.app.locals.connectDomainProviders as DomainSearchProvider[] | undefined,
        onToolSelected(name) {
          toolName = name;
          send(res, { type: "status", stage: name === SEARCH_WEB_TOOL.name ? "searchingWeb" : ["searchListings", "getResource", "compareListings"].includes(name) ? "searching" : "understanding" });
        },
        // Advice about these offers takes seconds to write: the offers show now, the words come under them.
        onAdviceResults(result) {
          const block = ListingBlock.safeParse({
            type: "LISTING_RESULTS",
            version: 1,
            payload: { resultSetId: result.resultSetId ?? randomUUID(), resourceIds: result.listings.map((listing) => listing.id), presentation: "RESULTS", listings: result.listings },
          });
          if (block.success) send(res, { type: "cards", block: block.data });
        },
        async onModelToolProgress(state) {
          const resumeCount =
            modelToolContinuation &&
            typeof modelToolContinuation === "object" &&
            Number.isInteger((modelToolContinuation as Record<string, unknown>).resumeCount)
              ? Number((modelToolContinuation as Record<string, unknown>).resumeCount)
              : state.resumeCount;
          await db.update(messages).set({
            metadata: {
              turnStatus: "pending",
              ...turnMetadata,
              modelToolContinuation: { ...state, resumeCount },
            },
          }).where(and(
            eq(messages.id, userMessageId),
            eq(messages.conversationId, conversation.id),
            eq(messages.senderId, req.actor!.id),
            eq(messages.actor, "USER"),
          ));
        },
      },
    )))), surfaceReference ? { surface: surfaceReference } : undefined));
    // G-05: provisional reply text while the model writes; the validated final text replaces it.
    const sendDraft = replyDraftSender((event) => send(res, event));
    const draftTurn = (message: string) =>
      runCancellableTurn({ turnId: userMessageId, actorId: req.actor!.id, conversationId: conversation.id }, () =>
        withReplyDraftSink((text) => (firstTextAt ??= Date.now(), sendDraft(text)), () => runTurn(message)));
    let execution = await draftTurn(runtimeMessage);
    // Photo search: when the distinctive words find nothing, one broader read-only search.
    const broader = visualAnalysis ? visualFallbackTerms(visualAnalysis) : undefined;
    if (broader && execution.result.kind === "SEARCH" && !execution.result.listings.length)
      execution = await draftTurn(`ابحث عن ${broader}`);
    toolName = execution.tool;
    const actionReceipts = await receiptsForTurn(conversation.id, req.actor!.id, userMessageId);
    execution.result = enforceModelAuthority(execution.result, actionReceipts);
    // A compound request's step plan lives on the user message that owns it (task-plan.ts).
    const completedTurnMetadata = {
      turnStatus: "completed",
      ...(execution.taskPlan ? { taskPlan: execution.taskPlan } : {}),
      ...(input.fromCard ? { fromCard: input.fromCard } : {}),
    };
    // Connect trial over without Go/Pro: told once, in the account's first reply after it ended.
    const connectNotice = await connectTrialEndedNotice(req.actor!.id, market).catch(() => null);
    const withPlanNotice = (text: string) => {
      const notice = execution.taskPlan ? taskPlanNotice(execution.taskPlan) : "";
      const withVisual = visualNotice ? `${visualNotice}\n\n${text}` : text;
      const withConnect = connectNotice ? `${withVisual}\n\n${connectNotice}` : withVisual;
      return notice ? `${withConnect}\n\n${notice}` : withConnect;
    };

    const toolResult = execution.result;
    if (toolResult.kind === "SURFACE") {
      const resultSetId = toolResult.resultSetId ?? randomUUID();
      const surfacePayload: Record<string, unknown> = {
        resultSetId,
        listings: [],
        surface: toolResult.surface,
        resourceIds: toolResult.resourceIds,
        resourceId: toolResult.resourceId,
        sellerContactRequested: toolResult.sellerContactRequested,
        hideMap: toolResult.hideMap,
        managementPreview: toolResult.managementPreview,
        draft: toolResult.draft,
        draftStep: toolResult.draftStep,
        cancelledDraftId: toolResult.cancelledDraftId,
        ...(toolResult.quotaOffer ? { quotaOffer: toolResult.quotaOffer } : {}),
        draftReview: toolResult.draftReview && toolResult.draftStep !== "published" && quickSellEnabled()
          ? { ...toolResult.draftReview, brand: await sellerBrand(req.actor!.id, market.id) }
          : toolResult.draftReview,
        saleBatch: toolResult.saleBatch,
        saleBatchItem: toolResult.saleBatchItem,
        cardPresentation: toolResult.cardPresentation,
        sellerInsight: toolResult.sellerInsight,
        universalCards: toolResult.universalCards,
        ...((toolResult as { publicBasket?: unknown }).publicBasket === true ? { publicBasket: true as const } : {}),
        ...((toolResult as { connectPick?: unknown }).connectPick === true ? { connectPick: true as const } : {}),
        ...((toolResult as { connectStoreCard?: unknown }).connectStoreCard === true ? { connectStoreCard: true as const } : {}),
        ...((toolResult as { connectStoreView?: unknown }).connectStoreView === true ? { connectStoreView: true as const } : {}),
        connectToolResult: toolResult.connectToolResult,
        // Connect is hidden before launch (owner decision): no workflow card reaches the chat.
        ...(connectWorkflowCardEnabled() ? { connectWorkflow: toolResult.connectWorkflow } : {}),
        displaySurface: toolResult.displaySurface,
        comparison: toolResult.comparison,
        purchaseReview: toolResult.purchaseReview,
        inventory: toolResult.inventory,
        inquiries: toolResult.inquiries,
        orders: toolResult.orders,
        cart: toolResult.cart,
        checkout: toolResult.checkout,
        fulfillment: toolResult.fulfillment,
        preparedAction: toolResult.preparedAction,
        preparedDraft: toolResult.preparedDraft,
        photoSuggestionStatus: toolResult.photoSuggestionStatus,
        photoSuggestions: toolResult.photoSuggestions,
        photoSuggestionUncertainties:
          toolResult.photoSuggestionUncertainties,
        employment: toolResult.employment,
        delivery: toolResult.delivery,
        promotion: toolResult.promotion,
        // Jassim Ads: the seller-builder card the Ads turn built from the stored task snapshot.
        adsCampaign:
          (toolResult.query as { kind?: unknown; card?: unknown } | null)?.kind === "ADS_CAMPAIGN"
            ? (toolResult.query as { card?: unknown }).card
            : undefined,
        adsCard:
          ["ADS_PREFERENCES", "ADS_ADVICE", "ADS_SHELF", "ADS_GO_SELL"].includes(
            String((toolResult.query as { kind?: unknown } | null)?.kind ?? ""),
          )
            ? (toolResult.query as { card?: unknown }).card
            : undefined,
        commerce: toolResult.commerce,
        tutorial: toolResult.tutorial,
        driver: toolResult.driver,
        provider: toolResult.provider,
        advice: toolResult.advice,
        memory: toolResult.memory,
        policyReview: toolResult.policyReview,
        negotiation: toolResult.negotiation,
        inquiry: toolResult.inquiry,
        control: toolResult.control,
        business: toolResult.business,
        relatesToAction: toolResult.relatesToAction,
        dealCard: toolResult.dealCard,
        merchantPolicy: toolResult.merchantPolicy,
      };
      // Item 4 (DINAR_JASSIM_STORE_ADVICE): after an ordinary answer, at most one «قد يعجبك» card from
      // Jassim's own stores, organic only (never an ad), and only when something matches the person's words.
      const storeAdvice = await (await import("../lib/store-advice")).storeAdviceFor({ market, conversationId: conversation.id, message, actorId: req.actor?.id, result: toolResult });
      if (storeAdvice) surfacePayload.displaySurface = storeAdvice.surface;
      const block = SurfaceBlock.parse({
        type: "SURFACE",
        version: 1,
        payload: {
          ...surfacePayload,
          // The envelope is server-derived: surface type, resource, lifecycle, allowed
          // capabilities, pending review and expiry come from the records above.
          card: buildCardEnvelope({
            conversationId: conversation.id,
            marketId: market.id,
            currency: market.currencyCode,
            token: toolResult.surface,
            resultSetId,
            // The task comes from the server's own turn (the stored task snapshot), never the model.
            ...(typeof (toolResult.query as { taskId?: unknown } | null)?.taskId === "string" &&
            /^[\p{L}\p{N}:_-]{4,80}$/u.test(String((toolResult.query as { taskId: string }).taskId))
              ? { taskId: String((toolResult.query as { taskId: string }).taskId), taskSeq: storedTaskSeq(toolResult.query, String((toolResult.query as { taskId: string }).taskId)) }
              // C2: a seller draft card is versioned by the conversation's draft count.
              : toolResult.surface === "SELL" ? { taskId: draftTaskId(conversation.id), taskSeq: (await draftCardCount(conversation.id)) + 1 } : {}),
            payload: surfacePayload,
            sourceTimestamp: new Date(),
            // Built in this turn from the records the tool just read.
            data: { freshness: "LIVE", retrievedAt: new Date() },
          }) ?? undefined,
        },
      });
      const body = withPlanNotice(toolResult.prompt ?? (
        toolResult.surface === "CLARIFY"
          ? "ما المنتج أو الخدمة التي تحتاجها؟ اذكر النوع والمواصفات لنبحث في السوق."
          : toolResult.surface === "UNSUPPORTED"
            ? "هذه الخدمة المتخصصة غير متاحة حاليًا. يمكنك البحث في العروض المنشورة أو متابعة الاستكشاف."
            : "تفضل، يمكنك متابعة طلبك هنا."));
      const assistant = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(messages)
          .values({
            id: randomUUID(),
            conversationId: conversation.id,
            actor: "ASSISTANT",
            body,
            contentType: "TEXT",
            // NEXT G2: inquiry answers quote the other party's words; they never become model history.
            // Jassim Ads: the task snapshot beside this message is what the next turn restores from,
            // and a pending stop is remembered until the seller confirms or cancels it.
            metadata: {
              replyToMessageId: userMessageId,
              ...(storeAdvice ? { storeAdvice: storeAdvice.record } : {}),
              ...(toolResult.inquiry ? { inquiryContent: true } : {}),
              ...(actionReceipts.length ? { actionReceipts } : {}),
              ...((toolResult.query as { taskSession?: unknown } | null)?.taskSession
                ? { taskSession: (toolResult.query as { taskSession: unknown }).taskSession }
                : {}),
              ...((toolResult.query as { adsPendingStop?: unknown } | null)?.adsPendingStop
                ? { adsPendingStop: (toolResult.query as { adsPendingStop: unknown }).adsPendingStop }
                : {}),
              // Jassim Ads: the product list the seller was just asked to choose from, so «الثاني»
              // in the next turn answers it.
              ...((toolResult.query as { adsSubjectPick?: unknown } | null)?.adsSubjectPick
                ? { adsSubjectPick: (toolResult.query as { adsSubjectPick: unknown }).adsSubjectPick }
                : {}),
              // Jassim Ads: an extension quoted to the seller, so the next «موافق» authorises exactly it.
              ...((toolResult.query as { adsPendingExtension?: unknown } | null)?.adsPendingExtension
                ? { adsPendingExtension: (toolResult.query as { adsPendingExtension: unknown }).adsPendingExtension }
                : {}),
              // Jassim Ads: a budget raise quoted to the seller, so the next «موافق» authorises exactly it.
              ...((toolResult.query as { adsPendingRaise?: unknown } | null)?.adsPendingRaise
                ? { adsPendingRaise: (toolResult.query as { adsPendingRaise: unknown }).adsPendingRaise }
                : {}),
            },
          })
          .returning();
        await tx
          .insert(aiUiBlocks)
          .values({
            id: randomUUID(),
            conversationId: conversation.id,
            messageId: row.id,
            blockType: "SURFACE",
            version: 1,
            payload: block.payload.delivery
              // The envelope is derived on every read; a stored copy would be stale by design.
              ? { ...block.payload, card: undefined, delivery: storableDeliveryPayload(block.payload.delivery) }
              : block.payload.dealCard
                // Never store payment instructions or party names: the card is rebuilt per reader.
                ? { ...block.payload, card: undefined, dealCard: storableDealCard(block.payload.dealCard) }
                : { ...block.payload, card: undefined },
            ordinal: 0,
          });
        const d5DraftBinding = (toolResult as typeof toolResult & {
          d5DraftBinding?: {
            sessionId: string;
            businessId: string;
            draftId: string;
          };
        }).d5DraftBinding;
        if (d5DraftBinding) {
          await recordSellerEmployeeDraftBindingTx(tx, {
            actorId: req.actor!.id,
            conversationId: conversation.id,
            marketId: market.id,
            sessionId: d5DraftBinding.sessionId,
            expectedBusinessId: d5DraftBinding.businessId,
            draftId: d5DraftBinding.draftId,
          });
        }
        if (
          (toolResult.query?.kind === "SELLER_CONTEXT" ||
            toolResult.query?.kind === "LISTING_PREVIEW" ||
            toolResult.query?.kind === "EMPLOYMENT" ||
            toolResult.query?.kind === "DELIVERY" ||
            toolResult.query?.kind === "PROMOTION" ||
            toolResult.query?.kind === "COMMERCE" ||
            toolResult.query?.kind === "DRIVER" ||
            toolResult.query?.kind === "ORDERS" ||
            toolResult.query?.kind === "CONNECT" ||
            toolResult.query?.kind === "CONNECT_PICK" ||
            toolResult.query?.kind === "CONNECT_SERVICE" ||
            toolResult.query?.kind === "INQUIRY" ||
            toolResult.query?.kind === "DEAL_RECALL" ||
            toolResult.query?.kind === "CONTROL" ||
            toolResult.query?.kind === "ADS_CAMPAIGN" ||
            toolResult.query?.kind === "ADS_PREFERENCES" ||
            toolResult.query?.kind === "ADS_ADVICE" ||
            toolResult.query?.kind === "ADS_SHELF" ||
            toolResult.query?.kind === "ADS_GO_SELL" ||
            SMART_STATE_KINDS.includes(String(toolResult.query?.kind))) &&
          toolResult.resultSetId &&
          // An answer that only discusses a pending action never becomes a newer step.
          !toolResult.relatesToAction
        ) {
          await tx.insert(aiResultSets).values({
            id: toolResult.resultSetId,
            conversationId: conversation.id,
            marketId: market.id,
            messageId: row.id,
            query: toolResult.query,
            resourceIds: toolResult.resourceIds ?? [],
            expiresAt:
              employmentStateExpiry(toolResult.query) ??
              deliveryStateExpiry(toolResult.query) ??
              promotionStateExpiry(toolResult.query) ??
              commerceStateExpiry(toolResult.query) ??
              driverStateExpiry(toolResult.query) ??
              // A pending Connect pick («اختر هذا») is kept 30 minutes.
              (toolResult.query?.kind === "CONNECT_PICK" || toolResult.query?.kind === "CONNECT_SERVICE" ? new Date(Date.now() + 30 * 60_000) : undefined) ??
              (SMART_STATE_KINDS.includes(String(toolResult.query?.kind)) ? new Date(Date.now() + 24 * 60 * 60 * 1000) : undefined) ??
              new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          });
        }
        await tx
          .update(conversations)
          .set({ updatedAt: new Date() })
          .where(eq(conversations.id, conversation.id));
        await tx.update(messages).set({ metadata: { ...completedTurnMetadata, timing: turnTiming() } }).where(eq(messages.id, userMessageId));
        return row;
      });
      // Comparing, negotiating or reviewing a purchase of a paid placement from the buyer's
      // own result set are server-observed qualified engagements («روح بع لي» billing).
      const engagement = ({ COMPARISON: "COMPARISON_STARTED", PURCHASE_REVIEW: "PURCHASE_REVIEW_STARTED", NEGOTIATION_REVIEW: "NEGOTIATION_STARTED" } as const)[toolResult.surface as "COMPARISON"];
      if (engagement) {
        const ids = [
          ...(toolResult.resourceIds ?? []),
          ...(toolResult.resourceId ? [toolResult.resourceId] : []),
          ...[(toolResult.purchaseReview as { listingId?: unknown } | undefined)?.listingId, (toolResult.negotiation as { listingId?: unknown } | undefined)?.listingId].filter((id): id is string => typeof id === "string"),
        ];
        await attributeEngagement(req, conversation.id, market, ids, engagement);
      }
      send(res, {
        type: "complete",
        conversation: conversationView({ ...conversation, title }),
        userMessage: {
          id: userMessageId,
          actor: "USER",
          turnStatus: "completed",
          body: message,
          createdAt: createdAt.toISOString(),
          blocks: [],
        },
        assistantMessage: {
          id: assistant.id,
          actor: "ASSISTANT",
          replyToMessageId: userMessageId,
          body,
          createdAt: assistant.createdAt.toISOString(),
          // The pending-action binding is server bookkeeping, as in history reads.
          blocks: [{ ...block, payload: { ...block.payload, relatesToAction: undefined } }],
          // What the ledger holds now for the actions this turn moved; never ids or raw facts.
          actionReceipts: await receiptViews({ actorId: req.actor!.id, conversationId: conversation.id }, actionReceipts.map((item) => item.actionId)),
        },
      });
      req.log.info(
        { event: "dinar_ai_turn", audience: "USER", conversationId: conversation.id, turnId, toolName, replyKind: toolResult.surface, status: "completed", ...callLedgerFields() },
        "JassimAI turn completed",
      );
      res.end();
      return;
    }

    const resultSetId = toolResult.resultSetId ?? randomUUID();
    if (toolResult.kind === "SEARCH" && toolResult.resultSetId) {
      const [source] = await db.select({ id: aiResultSets.id }).from(aiResultSets).where(and(
        eq(aiResultSets.id, resultSetId), eq(aiResultSets.conversationId, conversation.id),
        eq(aiResultSets.marketId, market.id), eq(aiResultSets.messageId, userMessageId),
      ));
      if (!source) throw fail(409, "تعذر التحقق من مصدر نتائج هذه الرسالة؛ أعد البحث.");
    }
    // Monetization V3: every organic search records its need; on zero or low supply,
    // eligible «روح بع لي» campaigns may add labelled paid options after the organic list.
    let demandTrigger: string | undefined;
    if (toolResult.kind === "SEARCH") {
      const sponsoredCampaigns: Record<string, { promotionId: string; placement: string }> = {
        ...((toolResult.query.sponsoredCampaigns as Record<string, { promotionId: string; placement: string }> | undefined) ?? {}),
      };
      for (const listing of toolResult.listings)
        if (listing.isSponsored && listing.sponsoredCampaignId && listing.sponsoredPlacement)
          sponsoredCampaigns[listing.id] = { promotionId: listing.sponsoredCampaignId, placement: listing.sponsoredPlacement };
      if (!toolResult.query.demandRescue) {
        try {
          const rescue = await afterOrganicSearch({ market, actorId: req.actor!.id, query: toolResult.query, listings: toolResult.listings });
          if (rescue.listings.length) {
            demandTrigger = rescue.trigger;
            toolResult.listings = [...toolResult.listings, ...rescue.listings];
            Object.assign(sponsoredCampaigns, rescue.sponsoredCampaigns);
            toolResult.query.demandRescue = rescue.trigger;
          }
        } catch (error) {
          req.log.warn({ event: "demand_rescue_failed", err: error instanceof Error ? error.message : "unknown" }, "demand rescue skipped");
        }
      } else demandTrigger = String(toolResult.query.demandRescue);
      const paidIds = toolResult.listings.filter((listing) => listing.isSponsored).map((listing) => listing.id);
      if (paidIds.length) {
        toolResult.query.sponsoredIds = paidIds;
        toolResult.query.sponsoredCampaigns = Object.fromEntries(Object.entries(sponsoredCampaigns).filter(([id]) => paidIds.includes(id)));
      }
    }
    if (visualAnalysis && toolResult.kind === "SEARCH")
      toolResult.listings = rankVisualMatches(visualAnalysis, toolResult.listings)
        .map(({ listing, match }) => Object.assign(listing, { visualMatch: match }));
    if (visualAnalysis && toolResult.kind === "SEARCH")
      toolResult.query.visualMatches = Object.fromEntries(toolResult.listings.map((listing) => [listing.id, listing.visualMatch]));
    if (toolResult.kind === "SEARCH" || toolResult.kind === "RESULTS" || toolResult.kind === "RESOURCE")
      toolResult.listings = await decoratePaidCards(toolResult.listings, toolResult.query, { actorId: req.actor!.id, marketId: market.id, resultSetId });
    const resourceIds = toolResult.listings.map((listing) => listing.id);
    req.log.info({ event: "dinar_response_source", conversationId: conversation.id, messageId: userMessageId,
      marketId: market.id, resultSetId, resourceIds, kind: toolResult.kind,
    }, "response and card bound to canonical result");
    const stateSource =
      toolResult.kind === "SEARCH" || toolResult.kind === "RESULTS"
        ? toolResult.query
        : undefined;
    const searchState = stateSource
      ? SearchStateSchema.parse({
          search:
            typeof stateSource.search === "string" ? stateSource.search : "",
          ...(typeof stateSource.categoryId === "string"
            ? { categoryId: stateSource.categoryId }
            : {}),
          filters: Array.isArray(stateSource.filters) ? stateSource.filters : [],
          ...(typeof stateSource.sort === "string"
            ? { sort: stateSource.sort }
            : {}),
        })
      : undefined;
    // A conversation keeps the market it started in (ownedConversation). After the account moved
    // to another market, a search here still reads this conversation's market — say so (W04).
    const marketNote =
      req.actor!.activeMarketId && req.actor!.activeMarketId !== conversation.marketId && (toolResult.kind === "SEARCH" || toolResult.kind === "RESULTS")
        ? ` هذه المحادثة مرتبطة بسوق ${conversation.marketId}، وسوقك الحالي ${req.actor!.activeMarketId}؛ لعروض سوقك الحالي ابدأ محادثة جديدة.`
        : "";
    const assistantText = (
      toolResult.kind === "RESOURCE"
        ? typeof (toolResult.query.buyer as { message?: unknown } | undefined)?.message === "string"
          ? String((toolResult.query.buyer as { message: string }).message)
          : toolResult.listings.length
            ? "هذا هو العرض الذي أشرت إليه. افتح البطاقة لمراجعة التفاصيل الحالية."
            : "لم يعد هذا العرض متاحًا في سوقك الحالي. يمكنك متابعة البحث من جديد."
        : toolResult.kind === "RESULTS"
          ? toolResult.listings.length
            // Phase 2: a re-display in another form carries its grounded note (no new search).
            ? toolResult.composition && typeof (toolResult.query.buyer as { message?: unknown } | undefined)?.message === "string"
              ? String((toolResult.query.buyer as { message: string }).message)
              : typeof (toolResult.query.buyer as { message?: unknown } | undefined)?.message === "string" && (toolResult.query.buyer as { display?: unknown }).display === true
                ? String((toolResult.query.buyer as { message: string }).message)
                : `عدت إلى نتائجك السابقة (${toolResult.listings.length}) بالترتيب نفسه.`
            : "لا توجد عروض متاحة الآن من نتائجك السابقة. يمكنك البحث من جديد."
          : toolResult.query.recommendation
            ? recommendationText(toolResult.query, toolResult.listings.length)
          : typeof (toolResult.query.buyer as { message?: unknown } | undefined)?.message === "string"
            ? String((toolResult.query.buyer as { message: string }).message)
          : toolResult.listings.length && toolResult.query.nearMeaning === true
            ? `لم أجد عروضًا تطابق كلماتك، وهذه ${toolResult.listings.length === 1 ? "أقرب نتيجة" : `أقرب ${toolResult.listings.length} نتائج`} في المعنى داخل جاسم. قد لا تكون ما تريده تمامًا؛ راجع التفاصيل من البطاقات.`
          : toolResult.listings.length && typeof toolResult.query.widenedFromCategory === "string"
            ? `لم أجد عروضًا مطابقة في تصنيف «${toolResult.query.widenedFromCategory}»، فعرضت ${countAr(toolResult.listings.length, { one: "عرضًا واحدًا", two: "عرضين", few: "عروض", many: "عرضًا" })} من تصنيفات أخرى حسب كلماتك.`
          : toolResult.listings.length && Array.isArray(toolResult.query.broadenedFrom)
            ? `لم أجد عروضًا تذكر «${toolResult.query.broadenedFrom.join(" ")}» تحديدًا، فوسعت البحث باستبعاد هذا الوصف فقط وعرضت ${countAr(toolResult.listings.length, { one: "عرضًا واحدًا", two: "عرضين", few: "عروض", many: "عرضًا" })} حسب بقية طلبك.`
          : toolResult.listings.length && typeof toolResult.query.complementNote === "string" && Array.isArray(toolResult.query.complements)
            // Contact-first release: the direct count stays separate from the labelled complements.
            ? `وجدت ${toolResult.listings.filter((listing) => !listing.isSponsored).length - toolResult.query.complements.length} ${toolResult.listings.filter((listing) => !listing.isSponsored).length - toolResult.query.complements.length === 1 ? "عرضًا منشورًا يطابق" : "عروض منشورة تطابق"} طلبك. ${toolResult.query.complementNote}`
          : toolResult.listings.length
            // P2: the count is the organic results; the labelled ad unit is not one of them.
            ? warmWordingEnabled()
              ? warm.searchFound(toolResult.listings.filter((listing) => !listing.isSponsored).length)
              : `وجدت ${countAr(toolResult.listings.filter((listing) => !listing.isSponsored).length, { one: "عرضًا منشورًا واحدًا يطابق", two: "عرضين منشورين يطابقان", few: "عروض منشورة تطابق", many: "عرضًا منشورًا تطابق" })} طلبك. راجع التفاصيل الحالية من بطاقات العرض.`
            : typeof toolResult.query.aboveBudget === "string"
              ? `لا يوجد ما يطابق طلبك ضمن هذا السعر. الأقرب ${toolResult.query.aboveBudget}، وهو فوق الحد الذي ذكرته.`
            : searchState?.filters.length
              ? warmWordingEnabled() ? warm.searchEmptyFiltered : "لم أجد عروضًا منشورة مطابقة في سوقك الحالي. جرّب إزالة أحد الشروط، مثل السعر أو المدينة، أو اكتب «امسح الفلاتر»."
              : warmWordingEnabled() ? warm.searchEmpty : "لم أجد عروضًا منشورة مطابقة في سوقك الحالي. جرّب كلمات أخرى أو تصنيفًا أوسع."
    ) + marketNote + (toolResult.kind === "RESOURCE" && toolResult.listings.length === 1
      // fitting-offers.ts: one extra offer only when the opened listing itself makes it fit.
      ? await fittingOfferLine(market, toolResult.listings[0]!.id, req.actor!.id).then((line) => (line ? ` ${line}` : "")).catch(() => "")
      : "");
    const organicCount = toolResult.listings.filter((listing) => !listing.isSponsored).length;
    const paidDemandCount = toolResult.listings.length - organicCount;
    const demandText =
      demandTrigger === "ZERO_RESULTS"
        ? `لم أجد عروضًا عادية مطابقة لطلبك. ${paidDemandCount === 1 ? "هذا خيار ممول يطابق" : "هذه خيارات ممولة تطابق"} شروطك (شارة «ممول»؛ ليست توصية من جاسم).`
        : demandTrigger === "LOW_SUPPLY"
          ? `وجدت ${organicCount} ${organicCount === 1 ? "عرضًا عاديًا" : "عروض عادية"} مطابقة، وبعدها ${paidDemandCount === 1 ? "خيار ممول يطابق" : "خيارات ممولة تطابق"} شروطك (شارة «ممول»).`
          : undefined;
    // Last gate before the reply is stored and sent: no model-authored commercial card, whatever produced the text.
    const finalAssistantText = withoutModelCardFences(withPlanNotice(demandTrigger === "USER_UNSATISFIED" || !demandText ? assistantText : demandText)).text;
    const assistantMessageId = randomUUID();
    const messageCreatedAt = new Date();
    const presentation = toolResult.kind === "RESOURCE" ? "DETAILS" : "RESULTS";
    // A highlight must name a listing this block actually shows; otherwise the layout alone stays.
    const composition = (toolResult.kind === "SEARCH" || toolResult.kind === "RESULTS") && toolResult.composition
      ? toolResult.composition.highlightId && !resourceIds.includes(toolResult.composition.highlightId)
        ? { source: toolResult.composition.source, layout: toolResult.composition.layout }
        : toolResult.composition
      : undefined;
    // Searches and restores always render a typed block, including a real empty state.
    const blocks =
      resourceIds.length || toolResult.kind !== "RESOURCE"
        ? [
            ListingBlock.parse({
              type: "LISTING_RESULTS",
              version: 1,
              payload: {
                resultSetId,
                resourceIds,
                ...(searchState ? { searchState } : {}),
                presentation,
                ...(composition ? { composition } : {}),
                listings: toolResult.listings,
                card: buildCardEnvelope({
                  conversationId: conversation.id,
                  marketId: market.id,
                  currency: market.currencyCode,
                  presentation,
                  resultSetId,
                  payload: {
                    resourceIds,
                    presentation,
                    ...(searchState ? { searchState } : {}),
                  },
                  sourceTimestamp: messageCreatedAt,
                  // The listings were searched in this turn.
                  data: { freshness: "LIVE", retrievedAt: new Date() },
                }) ?? undefined,
              },
            }),
          ]
        : [];
    const storedBlockPayload = StoredBlockPayload.parse({
      resultSetId,
      resourceIds,
      ...(searchState ? { searchState } : {}),
      presentation,
      ...(composition ? { composition } : {}),
    });
    // Search S4 (DINAR_CONNECT_UNIFIED_SEARCH, off by default): connected businesses' published
    // offers as a separate external block with its own CONNECT result set (never mixed into DINAR
    // listings or the cart). A failure here never fails the search.
    const connectCards = toolResult.kind === "SEARCH"
      ? await unifiedConnectCards(market, (toolResult.query as { search?: unknown }).search).catch((error) => {
          req.log.warn({ err: error, conversationId: conversation.id }, "unified connect cards skipped");
          return null;
        })
      : null;
    const connectResultSetId = connectCards ? randomUUID() : null;
    const connectBlock = connectCards
      ? SurfaceBlock.parse({
          type: "SURFACE",
          version: 1,
          payload: { resultSetId: connectResultSetId, listings: [], surface: "CONNECT_RESULTS", universalCards: connectCards, ...(await import("../connect/store-card")).connectStoreCardFlag(connectCards) },
        })
      : null;
    if (connectBlock) blocks.push(connectBlock as never);

    await db.transaction(async (tx) => {
      const [assistant] = await tx
        .insert(messages)
        .values({
          id: assistantMessageId,
          conversationId: conversation.id,
          body: finalAssistantText,
          actor: "ASSISTANT",
          contentType: "TEXT",
          metadata: { resultSetId: resourceIds.length ? resultSetId : null, replyToMessageId: userMessageId },
        })
        .returning();
      if (toolResult.kind === "SEARCH") {
        await tx.insert(aiResultSets).values({
          id: resultSetId,
          conversationId: conversation.id,
          marketId: market.id,
          messageId: assistant.id,
          query: toolResult.query,
          resourceIds,
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        }).onConflictDoUpdate({
          target: aiResultSets.id,
          set: { query: toolResult.query, resourceIds },
          setWhere: and(eq(aiResultSets.conversationId, conversation.id), eq(aiResultSets.marketId, market.id), eq(aiResultSets.messageId, userMessageId)),
        });
      }
      if (blocks.length) {
        await tx.insert(aiUiBlocks).values({
          id: randomUUID(),
          conversationId: conversation.id,
          messageId: assistant.id,
          blockType: "LISTING_RESULTS",
          version: 1,
          payload: storedBlockPayload,
          ordinal: 0,
        });
      }
      if (connectBlock && connectResultSetId) {
        await tx.insert(aiResultSets).values({
          id: connectResultSetId,
          conversationId: conversation.id,
          marketId: market.id,
          messageId: assistant.id,
          query: { kind: "CONNECT", universalCards: connectCards },
          resourceIds: [],
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        });
        await tx.insert(aiUiBlocks).values({
          id: randomUUID(),
          conversationId: conversation.id,
          messageId: assistant.id,
          blockType: "SURFACE",
          version: 1,
          payload: connectBlock.payload as Record<string, unknown>,
          ordinal: 1,
        });
      }
      await tx
        .update(conversations)
        .set({ updatedAt: messageCreatedAt })
        .where(eq(conversations.id, conversation.id));
      await tx.update(messages).set({ metadata: { ...completedTurnMetadata, timing: turnTiming() } }).where(eq(messages.id, userMessageId));
    });

    // Smart store card for the first organic store of this reply (best effort; never fails the turn).
    if (toolResult.kind === "SEARCH" && toolResult.listings.length)
      await issueCardForSearchReply({ actorId: req.actor!.id, market, conversationId: conversation.id, messageId: assistantMessageId, listings: toolResult.listings, search: searchState?.search }).catch((error) =>
        req.log.warn({ event: "smart_store_card_skipped", err: error instanceof Error ? error.message : "unknown" }, "smart store card skipped"),
      );
    const [updatedConversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversation.id));
    const userMessageView = {
      id: userMessageId,
      actor: "USER",
      turnStatus: "completed",
      body: message,
      createdAt: createdAt.toISOString(),
      blocks: [],
    };
    const assistantMessageView = {
      id: assistantMessageId,
      actor: "ASSISTANT",
      replyToMessageId: userMessageId,
      body: finalAssistantText,
      createdAt: messageCreatedAt.toISOString(),
      blocks,
    };
    // A paid placement the buyer opened from their own result set is a qualified engagement.
    if (toolResult.kind === "RESOURCE") {
      await attributeEngagement(req, conversation.id, market, resourceIds, "DETAIL_OPENED");
      // The product opened in the conversation is a view of it, as on its own page.
      for (const item of toolResult.listings.slice(0, 1))
        await recordListingView({ listingId: item.id, sellerId: item.sellerId, actorId: req.actor!.id });
    }
    send(res, { type: "delta", content: finalAssistantText });
    send(res, {
      type: "complete",
      conversation: conversationView(updatedConversation ?? conversation),
      userMessage: userMessageView,
      assistantMessage: assistantMessageView,
      blocks,
    });
    req.log.info(
      {
        event: "dinar_ai_turn",
        conversationId: conversation.id,
        turnId,
        audience: "USER",
        toolName,
        replyKind: toolResult.kind,
        resultCount: resourceIds.length,
        status: "completed",
        ...callLedgerFields(),
      },
      "JassimAI turn completed",
    );
    res.end();
  } catch (error) {
    // A mutation may have committed before a response failed. Never replay it blindly.
    await db.transaction(async (tx) => {
      const [current] = await tx.select().from(messages).where(eq(messages.id, userMessageId)).for("update");
      if (current?.metadata.turnStatus === "pending")
        await tx.update(messages).set({
          metadata: {
            ...current.metadata,
            turnStatus: addToCartIntent(message) || toolName === "addToCart" ? "uncertain" : "failed",
            // The user pressing Stop is not a fault; reports leave it out.
            ...(error instanceof TurnCancelledError ? { stoppedByUser: true } : {}),
          },
        }).where(eq(messages.id, userMessageId));
    });
    // The market is not open here yet: retrying cannot help, so say so instead of «try again».
    const marketClosed = error instanceof CountryLegalReadinessError && error.code === "COUNTRY_INTAKE_NOT_ACTIVE";
    const code = marketClosed
      ? "AI_MARKET_NOT_ACTIVE"
      : error instanceof TurnCancelledError
        ? "AI_TURN_CANCELLED"
        : error instanceof ToolRejectedError
        ? "AI_TOOL_REJECTED"
        : error instanceof AIProviderError
          ? "AI_PROVIDER_ERROR"
          : "AI_RUNTIME_ERROR";
    if (code === "AI_RUNTIME_ERROR") noteOpsSignal("SERVER_ERROR");

    req.log.warn(
      {
        event: "dinar_ai_turn",
        conversationId: conversation.id,
        turnId,
        toolName,
        audience: "USER",
        status: "failed",
        code,
        ...callLedgerFields(),
        ...safeTurnFailureMetadata(error),
      },
      "JassimAI turn failed",
    );
    send(res, {
      type: "error",
      code,
      message: marketClosed
        ? "السوق المختار غير مفعّل بعد في هذه البيئة، لذلك لا أستطيع البحث أو الرد فيه الآن. لم يُنفّذ أي إجراء؛ إعادة المحاولة لن تغيّر النتيجة."
        : "تعذر إكمال الرد الآن. رسالتك محفوظة، حاول مرة أخرى.",
    });
    res.end();
  }
});

export default router;
