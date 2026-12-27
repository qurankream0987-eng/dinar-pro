/**
 * Block F5 — publishing and resuming conversational listing drafts.
 *
 * Drafts stay conversation data (SELL blocks keyed by draftId). This adapter only adds
 * the two steps the shared runtime lacked: «انشره» opens an F0 PUBLISH_LISTING review
 * and «نعم» publishes through the Block B create authority (createListingForActor)
 * after re-reading the draft from server rows; «كمل الإعلان» brings an unfinished
 * draft back, and asks which one when there are several. Nothing is published without
 * the seller's explicit confirmation of the reviewed draft.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { aiResultSets, aiUiBlocks, conversations, db, users } from "@workspace/db";
import type { marketFor } from "../lib/markets";
import { categorySchema, listMarketplaceCategories } from "../lib/marketplace-categories";
import { createListingForActor } from "../routes/marketplace";
import { listingStoredPhotos, publicPhoneOf } from "../lib/publication-requirements";
import { listingQuotaOffer } from "../lib/paid-extras";
import { acceptedPaymentsLabel } from "../lib/accepted-payments";

function sameNumber(typed: string | undefined, account: string | null, marketId: string) {
  const a = publicPhoneOf(typed, marketId);
  const b = publicPhoneOf(account, marketId);
  return Boolean(a && b && a.e164 === b.e164);
}
import { confirmPendingAction, createPendingAction, proposeAction, type DelegatedActionAuthority } from "./action-foundation";
import { findOrdinalMention, parseResultReference } from "./arabic-normalization";
import { ConversationDraft, buildDraftReview, promptForDraftStep, saleBatchRemainingNote } from "./listing-draft";
import { normalizeSearch } from "./search-context";
import type { ToolResult } from "./tool-registry";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Draft = ReturnType<typeof ConversationDraft.parse>;

const PUBLISH = /^(?:نعم\s+)?(?:انشره|انشرها|انشر|انشر الاعلان|انشر العرض|نشر|نشر الاعلان|انشر المسوده)$/u;
// «كمل إعلاني / مسودتي», «نرجع للإعلان السابق», «خلينا نكمل المسودة» are the same request as
// «كمل الإعلان». Anchored on both ends: a sentence that merely mentions an ad passes on.
const RESUME =
  /^(?:(?:طيب|خلينا|خلنا|يلا|هيا|ممكن)\s+)?(?:كمل|اكمل|كملي|نكمل|لنكمل|تابع|نتابع|ارجع|نرجع|رجعنا|رجعني|نعود|عد|عودة|رجوع)\s*(?:لل|ل|الي|علي|في|بال|ب)?\s*(?:ال)?(?:اعلاني|اعلان|مسودتي|مسوده|عرضي|عرض|بيع)(?:\s+(?:السابق|القديم|الاول|الاخير)|\s+(?:اللي|الي|الذي)\s+(?:قبل|قبله|بديته|بداته|كان|بدات فيه))?$/u;
// «اعرض الإعلان قبل النشر», «راجع المسودة»: show the stored draft; it never publishes.
const REVIEW =
  /^(?:(?:اعرض|افتح|راجع|وريني|ورني|ارني|شوف)\s+(?:لي\s+)?)(?:ال)?(?:اعلان|اعلاني|مسوده|مسودة|مسودتي)(?:\s+قبل\s+(?:ال)?نشر(?:ه)?)?$/u;
/** «كمل الإعلان / كمل إعلاني» — for classifying a queued compound-request step. */
export const isDraftResumeRequest = (message: string) => RESUME.test(text(message));
const CONFIRM = /^(?:نعم|اكيد|اكد|تاكيد|موافق|تمام|اوكي|ok|yes|نفذ|انشره|نعم انشر|تاكيد النشر)$/u;
const CANCEL = /^(?:لا|كلا|الغاء|الغ|الغي|تراجع|لا تنشر)$/u;
/** «إلغاء المسودة» on the review: the publish is cancelled and the draft itself is discarded. */
const DISCARD = /^(?:(?:اريد|بدي|ابي|ابغي|ابغى)\s+)?(?:الغاء|الغي|الغ|احذف|امسح|كنسل)\s+(?:المسودة|المسوده|مسودة الاعلان|مسوده الاعلان|الاعلان المسودة|الاعلان المسوده)$|^تراجع\s+عن\s+(?:المسودة|المسوده)$/u;
const REQUEST_CHANGES = /^(?:احتاج\s+تعديل(?:ات)?|تحتاج\s+تعديل(?:ات)?|خلني\s+اعدل(?:ها)?|دعني\s+اعدل(?:ها)?|عدل(?:ها)?\s+قبل\s+النشر|راجعها\s+بعد\s+التعديل)$/u;
/** The draft card's «تعديل المسودة» button, and its spoken forms: which change comes next, in the seller's words. */
const EDIT_DRAFT = /^(?:(?:اريد|بدي|ابي|ابغي|ابغى|ودي|حاب)\s+(?:ان\s+)?)?(?:اعدل|عدل|تعديل|اغير|غير)\s+(?:علي\s+|على\s+)?(?:ال)?(?:مسوده|مسودة|مسودتي)$/u;
const EDIT_HINT = "ماذا تريد أن تغيّر؟ اكتبه كما تقوله، مثل: «خليه 50»، «الكمية 2»، «المنطقة خلدا»، «مع توصيل داخل عمان بـ 3 دنانير». يبقى الباقي كما هو ولا يُنشر شيء.";
const CLOSED_STEPS = ["published", "cancelled", "choose_draft"];
const ORDINAL_WORDS = ["الأول", "الثاني", "الثالث", "الرابع"];

/** The draft choice as 2–4 quick replies; each sends the ordinal a user would type. */
function draftChoices(drafts: { draft: Draft }[]) {
  return drafts.length >= 2 && drafts.length <= 4
    ? { advice: { kind: "CLARIFICATION_REQUIRED", options: drafts.map((item, index) => ({ label: item.draft.title ?? `مسودة ${index + 1}`, message: ORDINAL_WORDS[index]! })) } }
    : {};
}

const text = (message: string) => normalizeSearch(message).replace(/[؟?!،,.]+/g, " ").replace(/\s+/g, " ").trim();

/** «انشره», «انشر الإعلان»: a request to publish the draft in focus (Guest-first reads it too). */
export function isPublishDraftRequest(message: string): boolean {
  return PUBLISH.test(text(message));
}

async function configured() {
  return (await listMarketplaceCategories()).map(categorySchema);
}

/** The newest stored block of each draft in this conversation, newest draft first. */
async function conversationDrafts(conversationId: string) {
  const rows = await db
    .select({ id: aiUiBlocks.id, payload: aiUiBlocks.payload, createdAt: aiUiBlocks.createdAt })
    .from(aiUiBlocks)
    .where(and(
      eq(aiUiBlocks.conversationId, conversationId),
      sql`(${aiUiBlocks.payload}->'draft'->>'draftId' is not null or ${aiUiBlocks.payload}->>'cancelledDraftId' is not null)`,
    ))
    .orderBy(desc(aiUiBlocks.createdAt))
    .limit(200);
  const latest = new Map<string, { blockId: string; draft: Draft; step: string }>();
  for (const row of rows) {
    // «إلغاء المسودة» closes that draft for good: a later «كمل الإعلان» never brings it back.
    const cancelled = row.payload.cancelledDraftId;
    if (typeof cancelled === "string" && !row.payload.draft) {
      if (!latest.has(cancelled)) latest.set(cancelled, { blockId: row.id, draft: { draftId: cancelled } as Draft, step: "cancelled" });
      continue;
    }
    const parsed = ConversationDraft.safeParse(row.payload.draft);
    if (!parsed.success || !parsed.data.draftId || latest.has(parsed.data.draftId)) continue;
    latest.set(parsed.data.draftId, { blockId: row.id, draft: parsed.data, step: String(row.payload.draftStep ?? "") });
  }
  return [...latest.values()];
}

const open = (drafts: Awaited<ReturnType<typeof conversationDrafts>>) => drafts.filter((item) => !CLOSED_STEPS.includes(item.step));

/** Buyers and the salesperson read the delivery area and fee as the description's last line. */
function withDeliveryNote(draft: Draft): string {
  const description = draft.description ?? "";
  return draft.fulfilmentType === "DELIVERY" && draft.deliveryNote
    ? `${description.slice(0, 4800).trimEnd()}\nالتوصيل: ${draft.deliveryNote}`
    : description;
}

/** The canonical create body for a draft: the same fields the seller form sends. */
export function draftCreateBody(draft: Draft, accountPhone?: string) {
  const inventoryMode = draft.inventoryMode ?? (draft.availableQuantity ? "LIMITED" : "UNLIMITED");
  return {
    title: draft.title ?? "",
    category: draft.category ?? "",
    ...(draft.categoryId ? { categoryId: draft.categoryId } : {}),
    description: withDeliveryNote(draft),
    unitPrice: draft.unitPrice ?? null,
    pricingMode: draft.pricingMode === "FIXED" && draft.priceRepresentation === "STARTING_FROM"
      ? "OPEN_TO_OFFERS"
      : draft.pricingMode ?? "FIXED",
    ...(draft.priceRepresentation ? { priceRepresentation: draft.priceRepresentation } : {}),
    imageUrl: draft.imageUrl ?? "",
    imageUrls: draft.imageUrls ?? [],
    inventoryMode,
    availableQuantity: inventoryMode === "LIMITED" ? Number(draft.availableQuantity) : null,
    fulfilmentType: draft.fulfilmentType ?? "PICKUP",
    city: draft.city ?? "",
    area: draft.area ?? "",
    contactPhone:
      draft.contactPreference === "ACCOUNT_PHONE"
        ? (accountPhone ?? null)
        : draft.contactPreference === "LISTING_PHONE"
          ? (draft.contactPhone ?? null)
          : null,
    attributes: draft.attributes ?? {},
    // Contact-first release: choosing «رقمي» or a listing number in the draft IS the seller's
    // consent to show that number to signed-in buyers (the server stamps grantedAt). CHAT_ONLY
    // gives no consent, so such a draft cannot be published publicly.
    ...(draft.contactPreference === "ACCOUNT_PHONE" || draft.contactPreference === "LISTING_PHONE"
      ? { contactSharing: { phone: true, whatsapp: false } }
      : {}),
    ...(draft.paymentMethods?.length
      ? { paymentMethods: draft.paymentMethods }
      : {}),
    // Seller-declared methods (paid outside Jassim); omitted when the seller declared none.
    ...(draft.acceptedPayments ? { acceptedPayments: draft.acceptedPayments } : {}),
    ...(draft.negotiable !== undefined ? { negotiable: draft.negotiable } : {}),
    ...(draft.wholesaleTiers?.length ? { wholesaleTiers: draft.wholesaleTiers } : {}),
    ...(draft.minOrderQuantity !== undefined ? { minOrderQuantity: draft.minOrderQuantity } : {}),
  };
}

/**
 * Re-reads a draft for its owner from server rows: the newest stored block of that draft
 * in one of the actor's own conversations. Version is the draft's content, so any later
 * edit voids a review while the review's own card does not.
 */
export async function readDraftSnapshot(actorId: string, draftId: string, tx: any = db) {
  const [[actor], [row]] = await Promise.all([
    tx.select({ status: users.status, activeMarketId: users.activeMarketId }).from(users).where(eq(users.id, actorId)),
    tx
      .select({ id: aiUiBlocks.id, payload: aiUiBlocks.payload, marketId: conversations.marketId, ownerId: conversations.ownerUserId })
      .from(aiUiBlocks)
      .innerJoin(conversations, eq(conversations.id, aiUiBlocks.conversationId))
      .where(and(eq(conversations.ownerUserId, actorId), sql`${aiUiBlocks.payload}->'draft'->>'draftId' = ${draftId}`))
      .orderBy(desc(aiUiBlocks.createdAt))
      .limit(1),
  ]);
  if (!actor || !row) return undefined;
  const parsed = ConversationDraft.safeParse(row.payload.draft);
  const step = String(row.payload.draftStep ?? "");
  const missing = parsed.success ? buildDraftReview(parsed.data, await configured()).missingFields.length : 1;
  return {
    snapshot: {
      actorStatus: actor.status,
      actorMarketId: actor.activeMarketId,
      resourceMarketId: row.marketId,
      resourceStatus: step === "published" ? "PUBLISHED" : step === "cancelled" ? "CANCELLED" : missing ? "INCOMPLETE" : "COMPLETE",
      ownerId: row.ownerId ?? "",
      unitPriceMinor: null,
      available: null,
      version: createHash("sha256").update(JSON.stringify(parsed.success ? parsed.data : row.payload.draft ?? null)).digest("hex"),
    },
    draft: parsed.success ? parsed.data : undefined,
  };
}

/** PUBLISH_LISTING execution: the reviewed draft, re-read, through the Block B authority. */
export async function publishDraft(input: { actionId: string; actorId: string; draftId: string }) {
  const read = await readDraftSnapshot(input.actorId, input.draftId);
  if (!read?.draft) throw Object.assign(new Error("المسودة غير موجودة"), { status: 404 });
  const [actor] = await db.select().from(users).where(eq(users.id, input.actorId));
  if (!actor) throw Object.assign(new Error("الحساب غير موجود"), { status: 404 });
  // Owner phone policy 04/12 (confirmed 2026-12-12): a phone is mandatory (every account has one)
  // and its format was validated at registration; the seller may show any valid number they choose,
  // with consent. Verification is never claimed here.
  if (read.draft.contactPreference === "ACCOUNT_PHONE" && !actor.normalizedPhone)
    throw Object.assign(
      new Error("لا يوجد رقم في حسابك. أرسل رقمًا لهذا الإعلان أو اختر محادثة جاسم فقط."),
      { status: 409 },
    );
  // Publication requirements (owner decision 2026-12-12): a photo uploaded to Jassim, a consented
  // number and a definite price. Said here in the conversation's words; createListingForActor
  // enforces the same rule for every path (lib/publication-requirements.ts).
  const missing: string[] = [];
  if (!listingStoredPhotos({ imageUrl: read.draft.imageUrl, imageUrls: read.draft.imageUrls }).length) missing.push("أرسل صورة حقيقية للمنتج");
  if (!read.draft.unitPrice) missing.push("اكتب سعرًا محددًا بعملة السوق");
  if (read.draft.contactPreference !== "ACCOUNT_PHONE" && read.draft.contactPreference !== "LISTING_PHONE")
    missing.push("اختر رقمًا يظهر للمشترين («استخدم رقمي» أو اكتب رقمًا للإعلان)");
  // Owner phone rule: a typed number needs the seller's explicit confirmation that it is their
  // business contact (the account number needs no re-confirmation). Never called «verified».
  else if (
    read.draft.contactPreference === "LISTING_PHONE" &&
    read.draft.contactPhoneConfirmed !== true &&
    !sameNumber(read.draft.contactPhone, actor.normalizedPhone, actor.activeMarketId ?? "JO")
  )
    missing.push("أكّد أن الرقم الذي كتبته هو رقم التواصل لعملك («نعم»)");
  if (missing.length)
    throw Object.assign(new Error(`لا يمكن نشر العرض بعد: ${missing.join("، ثم ")}. لم يُنشر شيء وبقيت المسودة كما هي`), { status: 409, code: "PUBLICATION_REQUIREMENTS", expose: true });
  // The reviewed action id is the publish idempotency key: a retry returns the same listing.
  const created = await createListingForActor(
    actor,
    draftCreateBody(read.draft, actor.normalizedPhone),
    input.actionId,
  );
  return { listingId: created.listing.id, title: created.listing.title };
}

function sellTurn(draft: Draft, step: string, prompt: string, extra: Partial<ToolResult> = {}): { tool: string; version: number; result: ToolResult } {
  return { tool: "openSurface", version: 1, result: { kind: "SURFACE", surface: "SELL", query: {}, listings: [], draft, draftStep: step, prompt, ...extra } };
}

const chooseDraft = (drafts: { draft: Draft }[]) =>
  sellTurn({}, "choose_draft", `لديك ${drafts.length} مسودات غير مكتملة: ${drafts.map((item, index) => `${index + 1}. «${item.draft.title ?? "بدون عنوان"}»`).join("، ")}. أي واحدة تكمل؟`, {
    resourceIds: drafts.map((item) => item.draft.draftId!),
    ...draftChoices(drafts),
  });

/** Resume the exact seller draft interrupted by a tutorial, after rechecking its owner and market. */
export async function resumeConversationDraftById(input: {
  conversationId: string;
  actorId: string;
  market: Market;
  draftId: string;
}) {
  const [[conversation], item] = await Promise.all([
    db.select({
      ownerUserId: conversations.ownerUserId,
      marketId: conversations.marketId,
    }).from(conversations).where(eq(conversations.id, input.conversationId)).limit(1),
    conversationDrafts(input.conversationId).then((drafts) =>
      open(drafts).find((candidate) => candidate.draft.draftId === input.draftId),
    ),
  ]);
  if (
    !conversation ||
    conversation.ownerUserId !== input.actorId ||
    conversation.marketId !== input.market.id ||
    !item
  ) return null;

  const categories = await configured();
  return sellTurn(
    item.draft,
    item.step || "review",
    `رجعنا إلى مسودة «${item.draft.title ?? "بدون عنوان"}». ${promptForDraftStep(item.step || "review", item.draft, categories)}`,
    { draftReview: buildDraftReview(item.draft, categories) },
  );
}

/**
 * Claims «انشره» on the draft in focus, decisions on the actor's own PUBLISH_LISTING
 * review, «كمل الإعلان», and the choice that follows it. Everything else passes on.
 */
export async function executeDraftActionTurn(input: {
  conversationId: string;
  message: string;
  market: Market;
  actorId?: string;
  delegatedAuthority?: DelegatedActionAuthority;
}) {
  if (!input.actorId) return null;
  const actorId = input.actorId;
  const said = text(input.message);
  const editAsked = EDIT_DRAFT.test(said);
  const changesAsked = editAsked || REQUEST_CHANGES.test(said);
  const [latestSet] = await db
    .select()
    .from(aiResultSets)
    .where(and(eq(aiResultSets.conversationId, input.conversationId), eq(aiResultSets.marketId, input.market.id)))
    .orderBy(desc(aiResultSets.createdAt))
    .limit(1);
  const [latestBlock] = await db.select({ payload: aiUiBlocks.payload }).from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, input.conversationId)).orderBy(desc(aiUiBlocks.createdAt)).limit(1);
  const referencedSetId = typeof latestBlock?.payload.resultSetId === "string"
    ? latestBlock.payload.resultSetId
    : undefined;
  const [referencedSet] = referencedSetId
    ? await db.select().from(aiResultSets).where(and(
        eq(aiResultSets.id, referencedSetId),
        eq(aiResultSets.conversationId, input.conversationId),
        eq(aiResultSets.marketId, input.market.id),
      ))
    : [];
  // The latest card is the authority for review focus. Created-at ties must not let an older
  // pending action shadow a newer review card in the same millisecond.
  const pendingSet = referencedSet?.query.kind === "ACTION" ? referencedSet : latestSet;
  const pending = pendingSet?.query as { kind?: unknown; ownerId?: unknown; status?: unknown; action?: unknown; targetResource?: unknown } | undefined;
  const reviewOpen =
    pending?.kind === "ACTION" && pending.ownerId === actorId && pending.status === "PENDING" && pending.action === "PUBLISH_LISTING" &&
    latestBlock?.payload.resultSetId === pendingSet!.id;

  // A draft edit or intervening turn can make the old review card disappear from focus.
  // Consume the stale decision through the action authority (which expires it), then put
  // the current draft back in focus so the owner can request a fresh review explicitly.
  if (
    !reviewOpen &&
    pending?.kind === "ACTION" &&
    pending.ownerId === actorId &&
    pending.status === "PENDING" &&
    pending.action === "PUBLISH_LISTING" &&
    (CONFIRM.test(said) || CANCEL.test(said) || changesAsked)
  ) {
    const draftId = String(pending.targetResource);
    const read = await readDraftSnapshot(actorId, draftId);
    const outcome = await confirmPendingAction({
      actionId: pendingSet!.id,
      actorId,
      market: input.market,
      decision: CANCEL.test(said) || changesAsked ? "CANCEL" : "CONFIRM",
    });
    if (outcome.status === "REVIEW_REQUIRED" && read?.draft)
      return reviewTurn(input, read.draft, outcome.review.actionId, "تغيّرت المسودة منذ المراجعة السابقة. ");
    if (read?.draft)
      return sellTurn(
        read.draft,
        "review",
        "تغيّرت المحادثة أو المسودة بعد المراجعة السابقة؛ لم يُنشر شيء. راجع المسودة ثم اطلب مراجعة جديدة.",
        { draftReview: buildDraftReview(read.draft, await configured()) },
      );
    return sellTurn({}, "review", `${outcome.message} لم يُنشر شيء.`);
  }

  // ── The seller's decision on its own publish review.
  if (reviewOpen && PUBLISH.test(said)) {
    const draftId = String(pending!.targetResource);
    const read = await readDraftSnapshot(actorId, draftId);
    if (read?.draft) return reviewTurn(input, read.draft, pendingSet!.id);
  }

  if (reviewOpen && DISCARD.test(said)) {
    const draftId = String(pending!.targetResource);
    await confirmPendingAction({ actionId: pendingSet!.id, actorId, market: input.market, decision: "CANCEL" });
    return { tool: "openSurface", version: 1, result: { kind: "SURFACE", surface: "SELL", query: {}, listings: [], draftStep: "cancelled", cancelledDraftId: draftId, prompt: `أُلغيت مسودة الإعلان ولم يُنشر شيء. ابدأ من جديد عندما تكون مستعدًا.${await saleBatchRemainingNote(input.conversationId)}` } satisfies ToolResult };
  }

  if (reviewOpen && (CONFIRM.test(said) || CANCEL.test(said) || changesAsked)) {
    const draftId = String(pending!.targetResource);
    const read = await readDraftSnapshot(actorId, draftId);
    const changeRequested = changesAsked;
    const outcome = await confirmPendingAction({
      actionId: pendingSet!.id,
      actorId,
      market: input.market,
      decision: CANCEL.test(said) || changeRequested ? "CANCEL" : "CONFIRM",
    });
    if (outcome.status === "CONFIRMED" && outcome.result?.listingId)
      return sellTurn(read!.draft!, "published", `تم نشر الإعلان «${String(outcome.result.title)}» عبر نموذج النشر نفسه بعد التحقق من البيانات الحالية. يظهر الآن في «إعلاناتي».${await saleBatchRemainingNote(input.conversationId)}`, {
        resourceId: String(outcome.result.listingId),
        resourceIds: [String(outcome.result.listingId)],
      });
    if (outcome.status === "CANCELLED")
      return sellTurn(
        read!.draft!,
        "review",
        changeRequested
          ? editAsked ? EDIT_HINT : "أعدت المسودة للتعديل؛ لم يُنشر الإعلان. عدّلها ثم اطلب مراجعة جديدة."
          : "لم يُنشر الإعلان؛ بقيت المسودة كما هي. عدّلها أو اطلب مراجعة جديدة عندما تكون جاهزًا.",
      );
    if (outcome.status === "REVIEW_REQUIRED") return reviewTurn(input, read!.draft!, outcome.review.actionId, "تغيّرت المسودة منذ المراجعة. ");
    // Out of listings this month: what can be bought comes with the refusal, as buttons.
    const quotaOffer = await listingQuotaOffer(actorId, input.market).catch(() => undefined);
    return sellTurn(read?.draft ?? {}, "review", `لم يُنشر الإعلان: ${outcome.message}`, quotaOffer ? { quotaOffer } : {});
  }

  // ── «انشره» again on a draft that is already published: say so; never publish twice.
  if (PUBLISH.test(said) && latestBlock?.payload.surface === "SELL" && latestBlock.payload.draftStep === "published") {
    const published = ConversationDraft.safeParse(latestBlock.payload.draft);
    const listingId = typeof latestBlock.payload.resourceId === "string" ? latestBlock.payload.resourceId : undefined;
    return sellTurn(published.success ? published.data : {}, "published", "هذا الإعلان منشور بالفعل؛ لم أنشر نسخة ثانية. تجده في «إعلاناتي».", {
      ...(listingId ? { resourceId: listingId, resourceIds: [listingId] } : {}),
    });
  }

  // ── «انشره» or «تعديل المسودة»: the draft in focus, or the only open one when another reply came in between.
  const inFocus = latestBlock?.payload.surface === "SELL" && !CLOSED_STEPS.includes(String(latestBlock.payload.draftStep ?? "")) ? ConversationDraft.safeParse(latestBlock.payload.draft) : undefined;
  let target = inFocus?.success && inFocus.data.draftId ? { draft: inFocus.data, step: String(latestBlock!.payload.draftStep ?? "review") } : undefined;
  if (!target && (PUBLISH.test(said) || editAsked)) {
    const drafts = open(await conversationDrafts(input.conversationId));
    if (drafts.length === 1) target = { draft: drafts[0]!.draft, step: drafts[0]!.step || "review" };
    else if (drafts.length > 1) return chooseDraft(drafts);
    else if (editAsked) return sellTurn({}, "cancelled", "لا توجد مسودة إعلان مفتوحة لتعديلها. قل «أريد أبيع …» لبدء واحدة.");
  }
  if (editAsked && target)
    return sellTurn(target.draft, target.step === "publish_review" ? "review" : target.step, EDIT_HINT, { draftReview: buildDraftReview(target.draft, await configured()) });
  if (PUBLISH.test(said) && target) {
    const { draft } = target;
    const categories = await configured();
    const review = buildDraftReview(draft, categories);
    if (review.missingFields.length) {
      const { step } = target;
      return sellTurn(draft, step, `لا يمكن النشر بعد؛ ينقص: ${review.missingFields.map((field) => field.label).join("، ")}. ${promptForDraftStep(step, draft, categories)}`, { draftReview: review });
    }
    const action = await createPendingAction({
      conversationId: input.conversationId,
      actorId,
      market: input.market,
      proposal: proposeAction({ action: "PUBLISH_LISTING", targetResource: draft.draftId! }),
      ...(input.delegatedAuthority ? { delegatedAuthority: input.delegatedAuthority } : {}),
    });
    return reviewTurn(input, draft, action.actionId);
  }

  // ── «كمل الإعلان»: bring back an unfinished draft; several mean a choice, never a guess.
  const reviewRequest = REVIEW.test(said) || /^(?:شو|وش|ايش|ما)\s+(?:ناقص|الناقص)(?:\s+(?:للاعلان|بالمسوده))?$/u.test(said);
  if (RESUME.test(said) || reviewRequest) {
    const drafts = open(await conversationDrafts(input.conversationId));
    // «اعرض الإعلان» without a draft is not about a draft; other handlers keep it.
    if (reviewRequest && !drafts.length) return null;
    if (!drafts.length) return sellTurn({}, "cancelled", "لا توجد مسودة إعلان غير مكتملة في هذه المحادثة. قل «أريد أبيع …» لبدء واحدة.");
    if (drafts.length === 1) return resumed(drafts[0]!);
    return chooseDraft(drafts);
  }
  if (latestBlock?.payload.surface === "SELL" && latestBlock.payload.draftStep === "choose_draft") {
    const reference = parseResultReference(input.message) ?? findOrdinalMention(input.message);
    const ids = Array.isArray(latestBlock.payload.resourceIds) ? (latestBlock.payload.resourceIds as string[]) : [];
    if (reference?.kind === "INDEX") {
      const chosen = ids[reference.index];
      const draft = chosen ? open(await conversationDrafts(input.conversationId)).find((item) => item.draft.draftId === chosen) : undefined;
      if (!draft) return sellTurn({}, "choose_draft", `اختر رقمًا من المسودات الظاهرة (لديك ${ids.length}).`, { resourceIds: ids });
      return resumed(draft);
    }
  }
  return null;

  async function resumed(item: { draft: Draft; step: string }) {
    const categories = await configured();
    return sellTurn(item.draft, item.step || "review", `رجعنا إلى مسودة «${item.draft.title ?? "بدون عنوان"}». ${promptForDraftStep(item.step || "review", item.draft, categories)}`, {
      draftReview: buildDraftReview(item.draft, categories),
    });
  }
}

/**
 * G2 «رجعنا للجاكيت»: the open draft whose title names it, unchanged (same draftId, same
 * step). Several matches are a choice, never a guess; none passes on.
 */
export async function resumeNamedDraft(conversationId: string, name: string) {
  // «ساعة»/«ساعه»: the taa marbuta is folded on both sides before comparing.
  const fold = (value: string) => text(value).replace(/ة/g, "ه");
  const words = fold(name).split(" ").map((word) => word.replace(/^ال/u, "")).filter((word) => word.length >= 2);
  if (!words.length) return null;
  const drafts = open(await conversationDrafts(conversationId)).filter((item) => {
    const title = fold(item.draft.title ?? "");
    return words.every((word) => title.includes(word));
  });
  if (!drafts.length) return null;
  if (drafts.length > 1)
    return sellTurn({}, "choose_draft", `لديك ${drafts.length} مسودات بهذا الاسم: ${drafts.map((item, index) => `${index + 1}. «${item.draft.title ?? "بدون عنوان"}»`).join("، ")}. أي واحدة تقصد؟`, {
      resourceIds: drafts.map((item) => item.draft.draftId!),
      ...draftChoices(drafts),
    });
  const item = drafts[0]!;
  const categories = await configured();
  const step = item.step || "review";
  return sellTurn(item.draft, step, `رجعنا إلى مسودة «${item.draft.title ?? "بدون عنوان"}»؛ لم يُنشر شيء ولم يتغير فيها شيء. ${promptForDraftStep(step, item.draft, categories)}`, {
    draftReview: buildDraftReview(item.draft, categories),
  });
}

/** What buyers will see once the seller confirms (the confirmation is the seller's consent). */
function contactLine(draft: Draft) {
  if (draft.contactPreference === "ACCOUNT_PHONE") return " سيظهر للمشترين رقم حسابك المسجل للتواصل معك (لن نصفه بأنه موثق).";
  if (draft.contactPreference === "LISTING_PHONE" && draft.contactPhone) return ` سيظهر للمشترين الرقم ${draft.contactPhone} الذي أكدت أنه رقم التواصل لعملك.`;
  return "";
}
function paymentLine(draft: Draft) {
  return draft.acceptedPayments
    ? ` طرق الدفع التي ستظهر: ${acceptedPaymentsLabel(draft.acceptedPayments)} (الدفع بينك وبين المشتري خارج جاسم).`
    : " لم تحدد طريقة دفع؛ سيظهر للمشترين أن يتفقوا معك مباشرة.";
}

async function reviewTurn(input: { market: Market }, draft: Draft, actionId: string, lead = "") {
  const review = buildDraftReview(draft, await configured());
  const price = draft.unitPrice ? `${draft.unitPrice} ${input.market.currencyCode}` : "بالاتفاق";
  return sellTurn(
    draft,
    "publish_review",
    `${lead}هل تريد نشر الإعلان «${draft.title}» بسعر ${price}؟${contactLine(draft)}${paymentLine(draft)} سأتحقق من البيانات الحالية ثم أنشره عبر نموذج النشر نفسه. اكتب «نعم» للنشر أو «لا».`,
    { resultSetId: actionId, draftReview: review },
  );
}

/**
 * G-16 (1): the seller's open publish review, if the latest card is one. Read before a draft edit
 * so the edit reply can carry a fresh review (one «نعم» publishes) instead of a stale card.
 */
export async function openPublishReview(input: { conversationId: string; market: Market; actorId?: string }) {
  if (!input.actorId) return null;
  const [latestBlock] = await db.select({ payload: aiUiBlocks.payload }).from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, input.conversationId)).orderBy(desc(aiUiBlocks.createdAt)).limit(1);
  if (latestBlock?.payload.surface !== "SELL" || latestBlock.payload.draftStep !== "publish_review" || typeof latestBlock.payload.resultSetId !== "string") return null;
  const [set] = await db.select().from(aiResultSets).where(and(
    eq(aiResultSets.id, latestBlock.payload.resultSetId),
    eq(aiResultSets.conversationId, input.conversationId),
    eq(aiResultSets.marketId, input.market.id),
  )).limit(1);
  const q = set?.query as { kind?: unknown; ownerId?: unknown; status?: unknown; action?: unknown; targetResource?: unknown } | undefined;
  if (q?.kind !== "ACTION" || q.ownerId !== input.actorId || q.status !== "PENDING" || q.action !== "PUBLISH_LISTING") return null;
  return { actionId: set!.id, draftId: String(q.targetResource) };
}

/**
 * G-16 (1): after an edit of a draft that had an open review, retire the old review through the
 * action authority (CANCEL: it can never publish the pre-edit draft) and open a fresh one on the
 * current stored draft, in the same reply. Incomplete drafts keep the normal edit reply.
 */
export async function renewPublishReviewAfterEdit(
  input: { conversationId: string; market: Market; actorId: string; delegatedAuthority?: DelegatedActionAuthority },
  previous: { actionId: string; draftId: string },
  edited: unknown,
) {
  const parsed = ConversationDraft.safeParse(edited);
  if (!parsed.success || parsed.data.draftId !== previous.draftId) return null;
  const read = await readDraftSnapshot(input.actorId, previous.draftId);
  if (!read?.draft) return null;
  if (buildDraftReview(parsed.data, await configured()).missingFields.length) return null;
  await confirmPendingAction({ actionId: previous.actionId, actorId: input.actorId, market: input.market, decision: "CANCEL" });
  const action = await createPendingAction({
    conversationId: input.conversationId,
    actorId: input.actorId,
    market: input.market,
    proposal: proposeAction({ action: "PUBLISH_LISTING", targetResource: previous.draftId }),
    // Same digest readDraftSnapshot computes once this turn stores the edited draft.
    expectedVersion: createHash("sha256").update(JSON.stringify(parsed.data)).digest("hex"),
    ...(input.delegatedAuthority ? { delegatedAuthority: input.delegatedAuthority } : {}),
  });
  return reviewTurn(input, parsed.data, action.actionId, "حدّثت المسودة وجهّزت مراجعة جديدة بالبيانات الحالية. ");
}
