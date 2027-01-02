/**
 * Jassim Bird («جاسم الطائر», 2026-12-16): a Jassim Ads campaign format, not a parallel engine.
 *
 *  - The paid campaign is the canonical `promotion_campaigns` row, charged from the existing Jassim
 *    Ads sandbox wallet (commercial ledger). No new wallet, balance or escrow; prizes are never
 *    funded from any wallet: the merchant hands them over at redemption.
 *  - The automatic bird is shown to every signed-in user, paid subscribers included unless they
 *    turned every ad off (owner decision 2026-12-26), never to a
 *    visitor, at most once per global 3-hour cooldown that starts when the bird disappears (wrong answer, win,
 *    dismissal or the 60-second expiry). The cooldown is read from stored exposures, under a
 *    per-user transaction lock, so it survives refresh and device changes.
 *  - A user who asks Jassim for Bird campaigns gets the real, active, eligible ones as cards and
 *    picks one; that neither bypasses nor resets the cooldown.
 *  - Answers are validated on the server against the rules version the exposure showed. A win is
 *    announced only after the reward row is committed; the last reward is never over-allocated.
 *  - The Reward Pass carries an opaque single-use token (QR) and a short fallback code, stored only
 *    as hashes. Only the campaign's own merchant can redeem it, once.
 */
import { birdCampaignAllowed } from "../premium-ads-gate";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { and, asc, count, countDistinct, desc, eq, gt, gte, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import {
  birdAttempts,
  birdCampaigns,
  birdEvents,
  birdExposures,
  birdParticipations,
  birdRewardContacts,
  birdRewards,
  businessDelegations,
  businessOperatingProfiles,
  businessProfiles,
  db,
  markets,
  negotiations,
  offers,
  promotionCampaigns,
  users,
} from "@workspace/db";
import { chargeAvailable, creditSplit } from "../commercial-ledger";
import { actorKey, getCommercialPolicy, trafficClass } from "../commercial-policy";
import { adAudienceFor } from "./ad-audience";
import { listingPromotionEligibility } from "../promotions";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import {
  activateBusinessDelegation,
  BIRD_STAFF_CAPABILITIES,
  createBusinessDelegation,
  resolveBusinessDelegationAuthorityTx,
  revokeBusinessDelegation,
} from "../business-delegations";
import { foldArabicLetters, normalizeDigits } from "../../ai/arabic-normalization";
import { AD_WALLET_PAYMENT_KEY, adWalletUsable, lockedAccount, readAdWallet, walletCopy } from "./ad-wallet";
import { listingsStoppedByReview } from "./ad-review-store";
import { birdCloudCheckOn, cloudLineRefusal } from "./bird-cloud-check";
import { BIRD_PRICING_POLICY, BirdPricingError, durationLabel, formatJod, quoteBirdPrice, type BirdPriceQuote } from "./bird-pricing";
import { birdChargeFor, birdFxRateFor, BIRD_FX_LOCK_MS, formatMoneyLabel, freshLock, rateLabel, type BirdCharge, type BirdPriceLock } from "./bird-fx";

type Market = { id: string; currencyCode: string; minorUnitScale: number };
type Tx = any;
type CampaignRow = typeof birdCampaigns.$inferSelect;

export const BIRD_PLACEMENT = "JASSIM_BIRD";
export const BIRD_COOLDOWN_MS = 3 * 60 * 60 * 1000;
export const BIRD_AUTO_VISIBLE_MS = 60 * 1000;
export const BIRD_MANUAL_VISIBLE_MS = 10 * 60 * 1000;
export const BIRD_REWARD_VALID_DAYS = 30;
export const BIRD_WRONG_MESSAGE = "ليست الإجابة الصحيحة هذه المرة، حظاً أوفر!";
export const BIRD_ALREADY_REDEEMED = "هذه الجائزة سبق استردادها ولا يمكن استخدامها مرة أخرى";
export const BIRD_SPONSORED_LABEL = "مُموَّل";
const VERIFY_FAILURE_LIMIT = 10;
const VERIFY_WINDOW_MS = 10 * 60 * 1000;

export const BIRD_MECHANICS = ["SINGLE_QUESTION", "FIRST_N", "MULTI_QUESTION", "MULTI_STAGE", "EVERYONE_WINS", "KEYWORD", "PRODUCT_DISCOVERY"] as const;
export type BirdMechanic = (typeof BIRD_MECHANICS)[number];
export const BIRD_REWARD_KINDS = ["COUPON", "PHYSICAL", "CASH", "DIGITAL"] as const;
export type BirdRewardKind = (typeof BIRD_REWARD_KINDS)[number];

export const MECHANIC_LABELS: Record<BirdMechanic, string> = {
  SINGLE_QUESTION: "سؤال واحد",
  FIRST_N: "أول الفائزين",
  MULTI_QUESTION: "عدة أسئلة متتالية",
  MULTI_STAGE: "مراحل على عدة ظهورات",
  EVERYONE_WINS: "الكل يربح",
  KEYWORD: "كلمة سرية",
  PRODUCT_DISCOVERY: "اكتشف المنتج",
};
export const REWARD_KIND_LABELS: Record<BirdRewardKind, string> = {
  COUPON: "كوبون",
  PHYSICAL: "جائزة عينية",
  CASH: "جائزة نقدية",
  DIGITAL: "جائزة رقمية",
};
const STATUS_LABELS: Record<string, string> = {
  DRAFT: "مسودة",
  ACTIVE: "نشطة",
  PAUSED: "موقوفة مؤقتًا",
  EXHAUSTED: "نفدت الجوائز",
  ENDED: "منتهية",
  CANCELLED: "ملغاة",
};

/** One question or stage. `answers` are accepted answers, normalized; never sent to a player. */
export type BirdStage = { prompt: string; answers: string[]; hint?: string };
/** invite: the seller's own line in the cloud from the bird's beak; without one the cloud says the default. */
export type BirdRules = { stages: BirdStage[]; invite?: string };

export class BirdError extends Error {
  status: number;
  code: string;
  /** A deliberate, user-safe refusal: the API error boundary returns its message and code. */
  expose = true;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function jassimBirdEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_JASSIM_ADS?.trim().toLowerCase() === "true";
}

/**
 * PR-A9 (DINAR_BIRD_ON_REQUEST, off by default): a signed-in user who asks Jassim for the Bird gets one
 * now, inside the 3-hour cooldown too; that round is an automatic one, so the cooldown starts again
 * when it ends. A visitor sees the automatic bird as well; tapping it opens the sign-up card, counts
 * no attempt, and after sign-up the same campaign opens.
 */
export function birdOnRequestEnabled(env: NodeJS.ProcessEnv = process.env) {
  return jassimBirdEnabled(env) && env.DINAR_BIRD_ON_REQUEST?.trim().toLowerCase() === "true";
}

// ─── Text rules ──────────────────────────────────────────────────────────────

/** Deterministic answer normalization: Arabic letter folding, digits, case, spacing, punctuation. */
export function normalizeBirdAnswer(text: string): string {
  return foldArabicLetters(normalizeDigits(String(text ?? "")))
    .toLowerCase()
    .replace(/[ة]/g, "ه")
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .split(/\s+/u)
    .filter(Boolean)
    .map((word) => word.replace(/^(?:وال|ال)(?=\S{2,})/u, ""))
    .join(" ")
    .slice(0, 200);
}

// Links (any scheme, any domain such as wa.me, t.me, bit.ly or a .jo site), handles and phone
// numbers. Digits are folded to ASCII first, so Arabic-Indic digits are caught too.
const CONTACT_OR_LINK = /(https?:\/\/|www\.|\b[a-z0-9-]{1,63}\.(?:[a-z]{2,24})(?:\/|\b)|@[a-z0-9_]{3,}|(?:\+?\d[\s.\-]?){8,})/iu;

function cleanText(value: string, max: number, what: string): string {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!text) throw new BirdError(400, "EMPTY", `${what} فارغ.`);
  if (text.length > max) throw new BirdError(400, "TOO_LONG", `${what} أطول من ${max} حرفًا.`);
  if (CONTACT_OR_LINK.test(normalizeDigits(text))) throw new BirdError(400, "CONTACT_IN_TEXT", `${what} لا يقبل روابط أو أرقام تواصل.`);
  return text;
}

export function validateRules(mechanic: BirdMechanic, rules: BirdRules): BirdRules {
  const stages = Array.isArray(rules?.stages) ? rules.stages : [];
  if (mechanic === "EVERYONE_WINS") {
    // No question: the participant claims. An optional single question is still allowed; more is
    // refused, never cut, so no question the merchant wrote is dropped without a word.
    if (stages.length > 1) throw new BirdError(400, "TOO_MANY_QUESTIONS", "«الكل يربح» تقبل سؤالًا واحدًا على الأكثر. احذف الأسئلة الزائدة أولًا.");
    return { stages: stages.map((stage) => cleanStage(stage)) };
  }
  if (!stages.length) throw new BirdError(400, "QUESTION_MISSING", "السؤال والإجابة مطلوبان.");
  const multi = mechanic === "MULTI_QUESTION" || mechanic === "MULTI_STAGE";
  if (!multi && stages.length > 1) throw new BirdError(400, "TOO_MANY_QUESTIONS", "هذه الآلية تقبل سؤالًا واحدًا.");
  if (stages.length > 5) throw new BirdError(400, "TOO_MANY_QUESTIONS", "خمسة أسئلة أو مراحل على الأكثر.");
  return { stages: stages.map((stage) => cleanStage(stage)) };
}

function cleanStage(stage: BirdStage): BirdStage {
  const prompt = cleanText(stage.prompt, 160, "السؤال");
  // An unused answer slot is left out; it is not an empty answer.
  const answers = [...new Set((stage.answers ?? []).filter((answer) => String(answer ?? "").trim()).map((answer) => normalizeBirdAnswer(cleanText(answer, 60, "الإجابة"))).filter(Boolean))];
  if (!answers.length) throw new BirdError(400, "ANSWER_MISSING", "الإجابة الصحيحة مطلوبة.");
  if (answers.length > 5) throw new BirdError(400, "TOO_MANY_ANSWERS", "خمس صيغ للإجابة على الأكثر.");
  // A hint made only of spaces is left out, as an unused answer slot is; it is not an empty hint.
  return { prompt, answers, ...(String(stage.hint ?? "").trim() ? { hint: cleanText(stage.hint!, 120, "التلميح") } : {}) };
}

// ─── Events ──────────────────────────────────────────────────────────────────

export type BirdEventType =
  | "STAFF_LOOKUP"
  | "DRAFT_CREATED"
  | "DRAFT_EDITED"
  | "CAMPAIGN_APPROVED"
  | "CAMPAIGN_EDITED"
  | "CAMPAIGN_PAUSED"
  | "CAMPAIGN_RESUMED"
  | "IMPRESSION"
  | "MANUAL_LIST"
  | "MANUAL_START"
  | "DISMISS"
  | "OPEN"
  | "EXPIRE"
  | "ANSWER_WRONG"
  | "ANSWER_CORRECT"
  | "STAGE_COMPLETE"
  | "WIN"
  | "SOLD_OUT"
  | "REWARD_VIEW"
  | "VERIFY_OK"
  | "VERIFY_FAIL"
  | "REDEEM"
  | "REDEEM_REPEAT"
  | "CASH_USER_CONFIRMED"
  | "CONTACT_SHARED"
  | "CONTACT_WITHDRAWN";

async function recordEvent(
  tx: Tx,
  input: { type: BirdEventType; birdCampaignId?: string | null; viewerId?: string; actorId?: string; dedupKey: string; metadata?: Record<string, unknown> },
) {
  await tx
    .insert(birdEvents)
    .values({
      id: randomUUID(),
      birdCampaignId: input.birdCampaignId ?? null,
      eventType: input.type,
      viewerKey: input.viewerId ? actorKey(input.viewerId) : null,
      actorId: input.actorId ?? null,
      dedupKey: `${input.type}:${input.dedupKey}`,
      metadata: input.metadata ?? {},
      trafficClass: trafficClass(),
    })
    .onConflictDoNothing();
}

// ─── Reward tokens ───────────────────────────────────────────────────────────

function rewardSecret() {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new BirdError(503, "SIGNING_UNAVAILABLE", "تعذر إصدار رمز الجائزة الآن.");
  return secret;
}
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** The QR token: an unguessable keyed hash of the reward id. Only its sha256 is stored. */
export function rewardToken(rewardId: string): string {
  return createHmac("sha256", rewardSecret()).update(`dinar-bird-token\0${rewardId}`).digest("base64url");
}
/** The short fallback code (10 Crockford base32 characters, shown as XXXXX-XXXXX). */
export function rewardCode(rewardId: string): string {
  const bytes = createHmac("sha256", rewardSecret()).update(`dinar-bird-code\0${rewardId}`).digest();
  let out = "";
  for (let i = 0; i < 10; i += 1) out += CROCKFORD[bytes[i]! & 31];
  return `${out.slice(0, 5)}-${out.slice(5)}`;
}
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
export function normalizeRewardCode(code: string): string {
  return normalizeDigits(String(code ?? ""))
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
}
const codeHash = (code: string) => sha(`code:${normalizeRewardCode(code)}`);
const tokenHash = (token: string) => sha(`token:${String(token ?? "").trim()}`);
export const BIRD_QR_PREFIX = "JASSIM-BIRD:";

// ─── Reads shared by cards ───────────────────────────────────────────────────

async function subjectFacts(tx: Tx, campaign: Pick<CampaignRow, "listingId" | "sellerId">) {
  const [row] = await tx
    .select({ data: offers.data, status: offers.status, businessProfileId: offers.businessProfileId, sellerName: users.displayName })
    .from(offers)
    .innerJoin(users, eq(users.id, offers.sellerId))
    .where(eq(offers.id, campaign.listingId));
  let advertiser = row?.sellerName ?? "معلن";
  if (row?.businessProfileId) {
    const [profile] = await tx.select({ name: businessProfiles.displayName }).from(businessProfiles).where(eq(businessProfiles.id, row.businessProfileId));
    if (profile?.name) advertiser = profile.name;
  }
  return { productTitle: String(row?.data?.title ?? "منتج"), listingStatus: row?.status ?? "UNKNOWN", advertiser };
}

/** A cash prize is in its campaign's market currency (JOD for rows written before 2026-12-16 11:25). */
function cashLabel(valueMinor: number, currency: string | null | undefined) {
  return formatMoneyLabel(valueMinor, currency || BIRD_PRICING_POLICY.currencyCode);
}

function rewardLine(campaign: Pick<CampaignRow, "rewardKind" | "rewardLabel" | "rewardValueMinor" | "rewardCurrency">): string {
  if (!campaign.rewardKind || !campaign.rewardLabel) return "";
  if (campaign.rewardKind === "CASH" && campaign.rewardValueMinor) return `${campaign.rewardLabel} (${cashLabel(campaign.rewardValueMinor, campaign.rewardCurrency)} نقدًا من المتجر)`;
  if (campaign.rewardKind === "COUPON" && campaign.rewardValueMinor)
    return `${campaign.rewardLabel} (سعر خاص للفائز: ${cashLabel(campaign.rewardValueMinor, campaign.rewardCurrency)}، مرة واحدة)`;
  return campaign.rewardLabel;
}

function remainingOf(campaign: Pick<CampaignRow, "unlimited" | "inventoryTotal" | "issuedCount">): number | null {
  if (campaign.unlimited) return null;
  return Math.max(0, (campaign.inventoryTotal ?? 0) - campaign.issuedCount);
}

/**
 * The bird's message, built from approved campaign fields only. It never invents a reward or a
 * quantity, and never says that everyone wins unless the campaign is truly «everyone wins».
 */
export function birdMessage(
  campaign: Pick<CampaignRow, "mechanic" | "rewardKind" | "rewardLabel" | "rewardValueMinor" | "rewardCurrency" | "unlimited" | "inventoryTotal" | "issuedCount">,
  facts: { advertiser: string; productTitle: string },
): string {
  const parts = [`${facts.advertiser} يقدّم لك جاسم الطائر عن «${facts.productTitle}».`];
  const reward = rewardLine(campaign);
  if (reward) parts.push(`الجائزة: ${reward}.`);
  const remaining = remainingOf(campaign);
  if (campaign.mechanic === "EVERYONE_WINS") {
    parts.push(remaining === null ? "كل مشارك يحصل على الجائزة." : `كل مشارك يحصل على الجائزة ما دامت متوفرة: بقي ${remaining} من ${campaign.inventoryTotal}.`);
  } else if (remaining !== null) {
    parts.push(`الجوائز محدودة: بقي ${remaining} من ${campaign.inventoryTotal}، وتُمنح لأول من يجيب إجابة صحيحة.`);
  }
  return parts.join(" ");
}

/** What the flying bird says before it is tapped: the advertiser and a surprise, never the prize or its terms. */
export function birdInvite(facts: { advertiser: string }, rules?: unknown): string {
  const own = (rules as BirdRules | null | undefined)?.invite?.trim();
  return own || `${facts.advertiser} يحضّر لك مفاجأة!`;
}

/** The cloud line a seller writes: short, plain, no links or contact numbers. An empty one goes back to the default. */
export function cleanBirdInvite(value: string | null): string | undefined {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text ? cleanText(text, 70, "نص السحابة") : undefined;
}

// ─── Merchant: drafts, approval, lifecycle ──────────────────────────────────

export type BirdDraftPatch = {
  mechanic?: BirdMechanic;
  rules?: BirdRules;
  rewardKind?: BirdRewardKind;
  rewardLabel?: string;
  rewardValueMinor?: number | null;
  /**
   * A coupon that is a special price: the winner buys the campaign's own product once at this price
   * (minor units). Only this field stores an amount on a coupon; rewardValueMinor stays cash-only.
   */
  specialPriceMinor?: number | null;
  inventoryTotal?: number | null;
  unlimited?: boolean;
  maxAttempts?: number;
  durationMinutes?: number;
  /** The cloud line; null or empty puts the default back. Never a rules version change. */
  invite?: string | null;
};

export function draftMissing(campaign: Pick<CampaignRow, "mechanic" | "rules" | "rewardKind" | "rewardLabel" | "inventoryTotal" | "unlimited">): string[] {
  const missing: string[] = [];
  const stages = ((campaign.rules ?? {}) as BirdRules).stages ?? [];
  if (campaign.mechanic !== "EVERYONE_WINS" && !stages.length) missing.push("QUESTION");
  if (!campaign.rewardKind || !campaign.rewardLabel) missing.push("REWARD");
  if (!campaign.unlimited && !campaign.inventoryTotal) missing.push("WINNERS");
  return missing;
}

export const MISSING_LABELS: Record<string, string> = {
  QUESTION: "السؤال والإجابة الصحيحة",
  REWARD: "الجائزة",
  WINNERS: "عدد الفائزين (أو الكمية المتوفرة)",
};

async function ownedListing(tx: Tx, actorId: string, market: Market, listingId: string) {
  const [row] = await tx
    .select({ offer: offers, sellerStatus: users.status })
    .from(offers)
    .innerJoin(users, eq(users.id, offers.sellerId))
    .where(and(eq(offers.id, listingId), eq(offers.sellerId, actorId), eq(offers.marketId, market.id)));
  return row ?? null;
}

export async function createBirdDraft(input: { actorId: string; market: Market; listingId: string; conversationId?: string | null }) {
  // Owner decision 2026-12-21 (DINAR_PREMIUM_ADS_GATE): creating a Bird campaign is Go/Pro only.
  const gate = await birdCampaignAllowed(input.actorId, input.market);
  if (!gate.allowed) throw new BirdError(403, "PREMIUM_ADS_PLAN_REQUIRED", gate.message);
  return db.transaction(async (tx: Tx) => {
    const row = await ownedListing(tx, input.actorId, input.market, input.listingId);
    if (!row) throw new BirdError(404, "NOT_OWNER", "هذا المنتج ليس من منتجاتك في هذا السوق.");
    const eligible = await listingPromotionEligibility(row.offer, row.sellerStatus, input.market as any, tx);
    if (!eligible.ok) throw new BirdError(409, "NOT_ELIGIBLE", `${eligible.reason}.${eligible.fix ? ` ${eligible.fix}.` : ""}`);
    const id = randomUUID();
    await tx.insert(birdCampaigns).values({
      id,
      sellerId: input.actorId,
      marketId: input.market.id,
      listingId: input.listingId,
      conversationId: input.conversationId ?? null,
      status: "DRAFT",
      mechanic: "SINGLE_QUESTION",
      rules: { stages: [] },
      durationMinutes: BIRD_PRICING_POLICY.baseCoversMinutes,
    });
    await recordEvent(tx, { type: "DRAFT_CREATED", birdCampaignId: id, actorId: input.actorId, dedupKey: id });
    const [created] = await tx.select().from(birdCampaigns).where(eq(birdCampaigns.id, id));
    return created as CampaignRow;
  });
}

async function lockedOwnCampaign(tx: Tx, actorId: string, id: string): Promise<CampaignRow> {
  const [row] = await tx.select().from(birdCampaigns).where(eq(birdCampaigns.id, id)).for("update");
  if (!row || row.sellerId !== actorId) throw new BirdError(404, "NOT_FOUND", "الحملة غير موجودة.");
  return row;
}

/**
 * Applies a merchant's edit. A draft can change anything. A paid campaign keeps its paid window
 * (the existing Jassim Ads rule): its question, reward wording, winners count (never below what was
 * already issued) and attempts can change; a rules change bumps the rules version, so an answer to
 * an older question is judged by the version that was shown.
 */
export async function updateBirdCampaign(input: { actorId: string; id: string; patch: BirdDraftPatch }) {
  // Checked before the campaign is locked: a doubtful line may wait for the model.
  const line = input.patch.invite && birdCloudCheckOn() ? cleanBirdInvite(input.patch.invite) : undefined;
  if (line) {
    const [own] = await db.select({ marketId: birdCampaigns.marketId }).from(birdCampaigns).where(and(eq(birdCampaigns.id, input.id), eq(birdCampaigns.sellerId, input.actorId)));
    const refusal = own ? await cloudLineRefusal({ text: line, marketId: own.marketId, actorId: input.actorId }) : null;
    if (refusal) throw new BirdError(400, "CLOUD_LINE_REFUSED", refusal);
  }
  return db.transaction(async (tx: Tx) => {
    const current = await lockedOwnCampaign(tx, input.actorId, input.id);
    if (current.status === "CANCELLED" || current.status === "ENDED") throw new BirdError(409, "CLOSED", "هذه الحملة منتهية أو ملغاة ولا تُعدّل.");
    const live = current.status !== "DRAFT";
    const patch = input.patch;
    // Changing a draft whose payment page is open lets that payment go: the new terms need a new page.
    if (!live && current.campaignId) {
      await releasePendingBirdPayment(current.id, current.campaignId, "DRAFT_CHANGED", tx);
      current.campaignId = null;
    }
    if (live && patch.durationMinutes !== undefined && patch.durationMinutes !== current.durationMinutes)
      throw new BirdError(409, "WINDOW_FIXED", "مدة الحملة ثابتة بعد الدفع والتفعيل؛ لا يمكن تمديدها أو تقصيرها. يمكنك إنشاء حملة جديدة بعد انتهائها.");
    if (live && patch.mechanic && patch.mechanic !== current.mechanic)
      throw new BirdError(409, "MECHANIC_FIXED", "آلية الحملة ثابتة بعد التفعيل.");
    if (live && patch.rewardKind && patch.rewardKind !== current.rewardKind)
      throw new BirdError(409, "REWARD_KIND_FIXED", "نوع الجائزة ثابت بعد التفعيل؛ يمكنك تعديل وصفها أو عددها فقط.");
    const mechanic = (patch.mechanic ?? current.mechanic) as BirdMechanic;
    if (!BIRD_MECHANICS.includes(mechanic)) throw new BirdError(400, "MECHANIC_INVALID", "آلية غير معروفة.");
    const next: Partial<CampaignRow> = { mechanic };
    let rulesChanged = false;
    if (patch.rules) {
      next.rules = validateRules(mechanic, patch.rules);
      rulesChanged = JSON.stringify((next.rules as BirdRules).stages) !== JSON.stringify(((current.rules ?? {}) as BirdRules).stages ?? []);
    } else if (patch.mechanic && patch.mechanic !== current.mechanic) {
      const kept = ((current.rules ?? {}) as BirdRules).stages ?? [];
      next.rules = kept.length ? validateRules(mechanic, { stages: kept }) : { stages: [] };
    }
    // The cloud line lives beside the questions; it is kept through any change to them and never
    // counts as a rules change, so an answer already given is judged as before.
    const keptInvite = patch.invite !== undefined ? cleanBirdInvite(patch.invite) : ((current.rules ?? {}) as BirdRules).invite;
    if (next.rules || patch.invite !== undefined) {
      const { invite: _old, ...base } = ((next.rules as BirdRules | undefined) ?? (current.rules as BirdRules | null) ?? { stages: [] }) as BirdRules;
      next.rules = keptInvite ? { ...base, invite: keptInvite } : base;
    }
    if (patch.rewardKind !== undefined) {
      if (!BIRD_REWARD_KINDS.includes(patch.rewardKind)) throw new BirdError(400, "REWARD_KIND_INVALID", "نوع جائزة غير معروف.");
      next.rewardKind = patch.rewardKind;
    }
    if (patch.rewardLabel !== undefined) next.rewardLabel = cleanText(patch.rewardLabel, 80, "وصف الجائزة");
    const kind = (next.rewardKind ?? current.rewardKind) as BirdRewardKind | null;
    if (kind === "CASH") {
      // An explicit null clears the amount, so it is judged as null, not as the stored amount. A
      // switch to cash from another kind takes the amount only from this edit: a stored value that
      // belonged to another kind is never promoted to a cash prize.
      const value = patch.rewardValueMinor !== undefined ? patch.rewardValueMinor : current.rewardKind !== "CASH" ? null : current.rewardValueMinor;
      if (!value || !Number.isSafeInteger(value) || value <= 0) throw new BirdError(400, "CASH_VALUE", "حدد قيمة الجائزة النقدية بعملة سوقك.");
      next.rewardValueMinor = value;
      // The merchant names the prize in their own market's money (parsed at its precision).
      const [marketRow] = await tx.select({ currencyCode: markets.currencyCode }).from(markets).where(eq(markets.id, current.marketId));
      next.rewardCurrency = marketRow?.currencyCode ?? BIRD_PRICING_POLICY.currencyCode;
    } else if (
      kind === "COUPON" &&
      (patch.specialPriceMinor !== undefined
        ? patch.specialPriceMinor
        : current.rewardKind === "COUPON" && patch.rewardKind === undefined && patch.rewardLabel === undefined ? current.rewardValueMinor : null)
    ) {
      // A special price: the winner buys the campaign's own product once at that price. Only an edit
      // that names it sets it; a new prize text without one clears it. It must be a whole number of
      // minor units below the product's own price.
      const value = (patch.specialPriceMinor !== undefined ? patch.specialPriceMinor : current.rewardValueMinor)!;
      const [listing] = await tx.select({ unitPriceMinor: offers.unitPriceMinor }).from(offers).where(eq(offers.id, current.listingId));
      if (!Number.isSafeInteger(value) || value <= 0 || (listing?.unitPriceMinor != null && value >= listing.unitPriceMinor))
        throw new BirdError(400, "SPECIAL_PRICE", "السعر الخاص للفائز يجب أن يكون أقل من سعر المنتج الحالي.");
      next.rewardValueMinor = value;
      const [marketRow] = await tx.select({ currencyCode: markets.currencyCode }).from(markets).where(eq(markets.id, current.marketId));
      next.rewardCurrency = marketRow?.currencyCode ?? BIRD_PRICING_POLICY.currencyCode;
    } else {
      // Only a cash prize or a special price carries an amount; any other kind (or none) stores none.
      next.rewardValueMinor = null;
      next.rewardCurrency = null;
    }
    if (patch.unlimited !== undefined) next.unlimited = patch.unlimited;
    if (patch.inventoryTotal !== undefined) {
      if (patch.inventoryTotal !== null && (!Number.isSafeInteger(patch.inventoryTotal) || patch.inventoryTotal < 1 || patch.inventoryTotal > 100_000))
        throw new BirdError(400, "WINNERS_INVALID", "عدد الفائزين من 1 إلى 100000.");
      if (patch.inventoryTotal !== null && patch.inventoryTotal < current.issuedCount)
        throw new BirdError(409, "BELOW_ISSUED", `صدرت ${current.issuedCount} جائزة بالفعل؛ لا يمكن أن يقل العدد عنها.`);
      next.inventoryTotal = patch.inventoryTotal;
      if (patch.inventoryTotal !== null) next.unlimited = false;
    }
    const unlimited = next.unlimited ?? current.unlimited;
    if (unlimited) {
      if (mechanic !== "EVERYONE_WINS" || !(kind === "COUPON" || kind === "DIGITAL"))
        throw new BirdError(400, "UNLIMITED_INVALID", "الجوائز غير المحدودة متاحة فقط في «الكل يربح» مع كوبون أو جائزة رقمية لا تنفد فعلًا. حدد الكمية المتوفرة.");
      next.inventoryTotal = null;
    } else if (live && (next.inventoryTotal !== undefined ? next.inventoryTotal : current.inventoryTotal) == null)
      // A live campaign with limited prizes always has a count; a draft may leave it for later.
      throw new BirdError(400, "WINNERS_INVALID", "حدد عدد الفائزين؛ الحملة القائمة لا تبقى بلا عدد.");
    if (patch.maxAttempts !== undefined) {
      if (!Number.isInteger(patch.maxAttempts) || patch.maxAttempts < 1 || patch.maxAttempts > 5) throw new BirdError(400, "ATTEMPTS_INVALID", "عدد المحاولات من 1 إلى 5.");
      next.maxAttempts = patch.maxAttempts;
    }
    if (patch.durationMinutes !== undefined) {
      try {
        quoteBirdPrice(patch.durationMinutes);
      } catch (error) {
        if (error instanceof BirdPricingError) throw new BirdError(400, error.code, error.message);
        throw error;
      }
      next.durationMinutes = patch.durationMinutes;
    }
    if (rulesChanged && live) next.rulesVersion = current.rulesVersion + 1;
    // A paid campaign that ran out and got more winners serves again, but only inside its paid window:
    // more stock never revives a campaign whose window has ended.
    const unlimitedNow = next.unlimited ?? current.unlimited;
    const windowOpen = !current.endsAt || current.endsAt.getTime() > Date.now();
    if (current.status === "EXHAUSTED" && windowOpen && (unlimitedNow || (next.inventoryTotal && next.inventoryTotal > current.issuedCount))) next.status = "ACTIVE";
    await tx.update(birdCampaigns).set({ ...next, updatedAt: new Date() }).where(eq(birdCampaigns.id, current.id));
    // A changed question ends the rounds open on the old one, so no player is left on a stale view.
    if (next.rulesVersion !== undefined)
      await tx
        .update(birdExposures)
        .set({ endedAt: new Date(), endReason: "CAMPAIGN_ENDED" })
        .where(and(eq(birdExposures.birdCampaignId, current.id), isNull(birdExposures.endedAt)));
    await recordEvent(tx, {
      type: live ? "CAMPAIGN_EDITED" : "DRAFT_EDITED",
      birdCampaignId: current.id,
      actorId: input.actorId,
      dedupKey: randomUUID(),
      metadata: { fields: Object.keys(patch) },
    });
    const [updated] = await tx.select().from(birdCampaigns).where(eq(birdCampaigns.id, current.id));
    return updated as CampaignRow;
  });
}

export type BirdApproval =
  // status is the campaign's real state: ACTIVE after a new approval; a repeat reports what it is now.
  | { status: "ACTIVE" | "PAUSED" | "EXHAUSTED" | "ENDED"; created: boolean; campaign: CampaignRow; quote: BirdPriceQuote; charge: BirdCharge; availableMinor: number }
  | { status: "REFUSED"; code: string; message: string; shortfallMinor?: number; missing?: string[] }
  /** PR-A4: real payment. The campaign stays a draft until the provider's signed payment starts it. */
  | { status: "AWAITING_PAYMENT"; created: boolean; campaign: CampaignRow; quote: BirdPriceQuote; charge: Exclude<BirdCharge, { kind: "NO_RATE" }>; checkoutUrl: string; providerName: string; amountLabel: string };

/** The JOD quote and what it costs in the wallet's currency, from the market's current policy. */
async function chargeNow(tx: Tx, campaign: Pick<CampaignRow, "durationMinutes">, market: Market) {
  const quote = quoteBirdPrice(campaign.durationMinutes);
  if (market.currencyCode === quote.currencyCode) return { quote, charge: birdChargeFor(quote, market.currencyCode, null) };
  const policy = await getCommercialPolicy(market.id, tx);
  return { quote, charge: birdChargeFor(quote, market.currencyCode, birdFxRateFor(policy, market.currencyCode)) };
}

/**
 * The merchant is looking at a priced draft in a non-JOD market: keep the converted amount they see
 * for 30 minutes, so «موافق» charges exactly that even if the rate changes meanwhile. A fresh lock
 * for the same duration and currency is kept as is.
 */
export async function lockBirdDraftPrice(input: { actorId: string; market: Market; id: string; now?: Date }): Promise<BirdPriceLock | null> {
  const now = input.now ?? new Date();
  return db.transaction(async (tx: Tx) => {
    const draft = await lockedOwnCampaign(tx, input.actorId, input.id);
    if (draft.status !== "DRAFT" || draft.campaignId || draft.marketId !== input.market.id) return null;
    const { quote, charge } = await chargeNow(tx, draft, input.market);
    if (charge.kind !== "CONVERTED") return null;
    const kept = freshLock(draft.priceBreakdown, { currencyCode: charge.currencyCode, durationMinutes: draft.durationMinutes, jodMinor: quote.totalMinor, now });
    if (kept) return kept;
    const lock: BirdPriceLock = {
      lock: true,
      currencyCode: charge.currencyCode,
      durationMinutes: draft.durationMinutes,
      jodMinor: quote.totalMinor,
      chargeMinor: charge.chargeMinor,
      perJod: charge.perJod,
      policyVersion: charge.policyVersion,
      lockedAt: now.toISOString(),
    };
    await tx.update(birdCampaigns).set({ priceBreakdown: lock }).where(eq(birdCampaigns.id, draft.id));
    return lock;
  });
}

function chargeFromLock(lock: BirdPriceLock): Extract<BirdCharge, { kind: "CONVERTED" }> {
  return { kind: "CONVERTED", currencyCode: lock.currencyCode, chargeMinor: lock.chargeMinor, jodMinor: lock.jodMinor, perJod: lock.perJod, policyVersion: lock.policyVersion };
}

/**
 * The merchant's «موافق» on the priced card. The price is recomputed here from the stored duration;
 * the sandbox wallet is charged once and the canonical campaign row is written in one transaction.
 * Idempotent: a second approval of the same draft returns the paid campaign.
 *
 * A non-JOD wallet is charged the converted amount the merchant was shown (the lock). Without a
 * fresh lock nothing is charged: the current amount is locked and shown again for a new «موافق».
 */
/** Every check before money is taken, shared by the sandbox wallet and the provider page (PR-A4). */
async function approvalReady(
  tx: Tx,
  draft: CampaignRow,
  current: Awaited<ReturnType<typeof chargeNow>>,
  input: { actorId: string; market: Market },
  now: Date,
): Promise<{ refusal: Extract<BirdApproval, { status: "REFUSED" }> } | { quote: BirdPriceQuote; charge: Exclude<BirdCharge, { kind: "NO_RATE" }> }> {
  const quote = current.quote;
    if (draft.status !== "DRAFT") return { refusal: { status: "REFUSED", code: "CLOSED", message: "هذه المسودة لم تعد قابلة للتفعيل. لم يُخصم أي مبلغ." } as const };
    if (draft.marketId !== input.market.id) return { refusal: { status: "REFUSED", code: "MARKET_CHANGED", message: "أُنشئت هذه الحملة في سوق آخر؛ بدّل إلى سوقها لاعتمادها. لم يُخصم أي مبلغ." } as const };
    if (current.charge.kind === "NO_RATE")
      return { refusal: {
        status: "REFUSED",
        code: "CURRENCY_NO_RATE",
        message: `تُسعّر حملات جاسم الطائر بالدينار الأردني ويُحوَّل السعر إلى عملة محفظتك، لكن لا يوجد بعد سعر صرف معتمد لعملة ${input.market.currencyCode}. لم يُخصم أي مبلغ.`,
      } as const };
    let charge: Exclude<BirdCharge, { kind: "NO_RATE" }> = current.charge;
    if (charge.kind === "CONVERTED") {
      const lock = freshLock(draft.priceBreakdown, { currencyCode: charge.currencyCode, durationMinutes: draft.durationMinutes, jodMinor: quote.totalMinor, now });
      if (!lock) {
        const renewed: BirdPriceLock = {
          lock: true,
          currencyCode: charge.currencyCode,
          durationMinutes: draft.durationMinutes,
          jodMinor: quote.totalMinor,
          chargeMinor: charge.chargeMinor,
          perJod: charge.perJod,
          policyVersion: charge.policyVersion,
          lockedAt: now.toISOString(),
        };
        await tx.update(birdCampaigns).set({ priceBreakdown: renewed }).where(eq(birdCampaigns.id, draft.id));
        return { refusal: {
          status: "REFUSED",
          code: "PRICE_REFRESHED",
          message: `حدّثت المبلغ بعملة محفظتك: ${formatJod(quote.totalMinor)} = ${formatMoneyLabel(charge.chargeMinor, charge.currencyCode)} (${rateLabel(charge.perJod, charge.currencyCode)})، ثابت لمدة ${BIRD_FX_LOCK_MS / 60_000} دقيقة. قل «موافق» لاعتماده. لم يُخصم أي مبلغ.`,
        } as const };
      }
      charge = chargeFromLock(lock);
    }
    const missing = draftMissing(draft);
    if (missing.length)
      return { refusal: { status: "REFUSED", code: "INCOMPLETE", missing, message: `ينقص قبل التفعيل: ${missing.map((key) => MISSING_LABELS[key]).join("، ")}. لم يُخصم أي مبلغ.` } as const };
    const listing = await tx
      .select({ offer: offers, sellerStatus: users.status })
      .from(offers)
      .innerJoin(users, eq(users.id, offers.sellerId))
      .where(and(eq(offers.id, draft.listingId), eq(offers.sellerId, input.actorId), eq(offers.marketId, input.market.id)))
      .for("update", { of: offers });
    if (!listing[0]) return { refusal: { status: "REFUSED", code: "NOT_ELIGIBLE", message: "هذا المنتج ليس من منتجاتك. لم يُخصم أي مبلغ." } as const };
    const eligible = await listingPromotionEligibility(listing[0].offer, listing[0].sellerStatus, input.market as any, tx);
    if (!eligible.ok) return { refusal: { status: "REFUSED", code: "NOT_ELIGIBLE", message: `${eligible.reason}. لم يُخصم أي مبلغ.` } as const };
  return { quote, charge };
}

export async function approveBirdCampaign(input: { actorId: string; market: Market; id: string; now?: Date }): Promise<BirdApproval> {
  // Go/Pro, or (DINAR_BIRD_ONCE_FOR_REGISTERED) a registered account's one campaign; this one is not counted against itself.
  const gate = await birdCampaignAllowed(input.actorId, input.market, input.id);
  if (!gate.allowed) return { status: "REFUSED", code: "PREMIUM_ADS_PLAN_REQUIRED", message: gate.message };
  // PR-A4: where the market takes real promotion payments, the Bird is paid on the provider's page,
  // never from the wallet (the same gates as every other fixed-price campaign).
  const { promotionPaymentAvailability } = await import("../promotion-payments");
  const availability = await promotionPaymentAvailability(input.market as any);
  if (availability.available) return startBirdProviderCheckout(input, availability.providerKey);
  if (!adWalletUsable())
    return { status: "REFUSED", code: "WALLET_SANDBOX_DISABLED", message: "محفظة الإعلانات التجريبية غير مفعلة في هذه البيئة، ولم يُخصم أي مبلغ." };
  const now = input.now ?? new Date();
  return db.transaction(async (tx: Tx) => {
    const draft = await lockedOwnCampaign(tx, input.actorId, input.id);
    const current = await chargeNow(tx, draft, input.market);
    const quote = current.quote;
    if (draft.campaignId && draft.status === "DRAFT")
      return { status: "REFUSED", code: "PAYMENT_PENDING", message: "لهذه الحملة دفع قيد الإتمام عند مزود الدفع. لم يُخصم أي مبلغ من المحفظة." } as const;
    if (draft.campaignId) {
      const wallet = await readAdWallet(input.actorId, input.market);
      const paid = (draft.priceBreakdown as { charge?: BirdCharge } | null)?.charge ?? current.charge;
      // A repeat charges nothing and reports the campaign as it is: paused stays paused, and a passed
      // paid window reads as ended even before a read settles it.
      const ended = draft.endsAt !== null && draft.endsAt.getTime() <= now.getTime();
      const state = ended || draft.status === "ENDED" ? "ENDED" : draft.status === "PAUSED" ? "PAUSED" : draft.status === "EXHAUSTED" ? "EXHAUSTED" : "ACTIVE";
      return { status: state, created: false, campaign: draft, quote, charge: paid, availableMinor: wallet.status === "AVAILABLE" ? wallet.availableMinor : 0 } as const;
    }
    const ready = await approvalReady(tx, draft, current, input, now);
    if ("refusal" in ready) return ready.refusal;
    const charge = ready.charge;
    const money = (minor: number) => formatMoneyLabel(minor, charge.currencyCode);
    const account = await lockedAccount(input.actorId, input.market, tx);
    const available = account.paidAvailableMinor + account.promoAvailableMinor;
    if (available < charge.chargeMinor)
      return { status: "REFUSED", code: "INSUFFICIENT", shortfallMinor: charge.chargeMinor - available, message: `الرصيد لا يكفي: ينقص ${money(charge.chargeMinor - available)}. لم يُخصم أي مبلغ.` } as const;
    const policy = await getCommercialPolicy(input.market.id, tx);
    if (!creditSplit(account, charge.chargeMinor, policy))
      return { status: "REFUSED", code: "INSUFFICIENT", shortfallMinor: charge.chargeMinor, message: "الرصيد المتاح لا يغطي هذه الحملة وفق سياسة استخدام الرصيد. لم يُخصم أي مبلغ." } as const;
    const ledgerKey = `bird-wallet:${draft.id}`;
    const campaignId = randomUUID();
    const fx: Record<string, string | number> = charge.kind === "CONVERTED" ? { jodMinor: charge.jodMinor, perJod: charge.perJod, ratePolicyVersion: charge.policyVersion } : {};
    await tx.insert(promotionCampaigns).values({
      id: campaignId,
      sellerId: input.actorId,
      marketId: input.market.id,
      subjectKind: "LISTING",
      listingId: draft.listingId,
      currencyCode: charge.currencyCode,
      totalMinor: charge.chargeMinor,
      itemsCount: 1,
      paymentProviderKey: AD_WALLET_PAYMENT_KEY,
      paymentReference: ledgerKey,
      paymentStatus: "PROVIDER_PAID",
      status: "ACTIVE",
      idempotencyKey: ledgerKey,
      conversationId: draft.conversationId ?? null,
    } as typeof promotionCampaigns.$inferInsert);
    const charged = await chargeAvailable(tx, account, {
      entryType: "PROMOTION_PURCHASE",
      amountMinor: charge.chargeMinor,
      productType: BIRD_PLACEMENT,
      pricingVersion: quote.policyVersion,
      idempotencyKey: ledgerKey,
      market: input.market as any,
      metadata: {
        birdCampaignId: draft.id,
        campaignId,
        durationMinutes: draft.durationMinutes,
        extraDays: quote.extraDays,
        extraHours: quote.extraHours,
        roundedUp: quote.roundedUp,
        source: AD_WALLET_PAYMENT_KEY,
        ...fx,
      },
    });
    await tx
      .update(birdCampaigns)
      .set({
        campaignId,
        status: "ACTIVE",
        startsAt: now,
        endsAt: new Date(now.getTime() + draft.durationMinutes * 60_000),
        priceMinor: charge.chargeMinor,
        priceCurrency: charge.currencyCode,
        pricingVersion: quote.policyVersion,
        priceBreakdown: { ...quote, charge },
        updatedAt: now,
      })
      .where(eq(birdCampaigns.id, draft.id));
    await recordEvent(tx, { type: "CAMPAIGN_APPROVED", birdCampaignId: draft.id, actorId: input.actorId, dedupKey: draft.id, metadata: { totalMinor: charge.chargeMinor, currencyCode: charge.currencyCode, campaignId, ...fx } });
    const [paid] = await tx.select().from(birdCampaigns).where(eq(birdCampaigns.id, draft.id));
    return {
      status: "ACTIVE",
      created: true,
      campaign: paid as CampaignRow,
      quote,
      charge,
      availableMinor: charged.account.paidAvailableMinor + charged.account.promoAvailableMinor,
    } as const;
  });
}

/** The provider key of the pending campaign of a draft, as `bird-provider:<draft>:<n>`. */
const BIRD_PROVIDER_PREFIX = "bird-provider:";

/**
 * PR-A4: «موافق» on a Bird draft in a market with real promotion payments. The server price (the
 * JOD quote, converted with the 30-minute lock where the market is not JOD) becomes one
 * `promotion_campaigns` row waiting for payment, and the provider's page is opened for exactly that
 * amount. The Bird stays a DRAFT: only the provider's signed PAID event for the same amount starts
 * it (`activateBirdFromPayment`). Repeating «موافق» returns the same page. Prizes never pass through
 * Jassim: the merchant hands them over, as before.
 */
async function startBirdProviderCheckout(input: { actorId: string; market: Market; id: string; now?: Date }, providerKey: string): Promise<BirdApproval> {
  const { chargeNote, promotionBillingProvider } = await import("../promotion-billing");
  const provider = promotionBillingProvider(providerKey)!;
  const now = input.now ?? new Date();
  const reserved = await db.transaction(async (tx: Tx) => {
    const draft = await lockedOwnCampaign(tx, input.actorId, input.id);
    const current = await chargeNow(tx, draft, input.market);
    if (draft.campaignId) {
      const [pending] = await tx.select().from(promotionCampaigns).where(eq(promotionCampaigns.id, draft.campaignId)).for("update");
      if (draft.status === "DRAFT" && pending?.status === "PENDING_PAYMENT") {
        const paid = (draft.priceBreakdown as { charge?: Exclude<BirdCharge, { kind: "NO_RATE" }> } | null)?.charge;
        return { kind: "PENDING" as const, draft, campaign: pending, quote: current.quote, charge: paid ?? (current.charge as Exclude<BirdCharge, { kind: "NO_RATE" }>), created: false };
      }
      if (draft.status !== "DRAFT") return { kind: "DONE" as const, draft };
    }
    const ready = await approvalReady(tx, draft, current, input, now);
    if ("refusal" in ready) return { kind: "REFUSED" as const, refusal: ready.refusal };
    const campaignId = randomUUID();
    const [campaign] = await tx
      .insert(promotionCampaigns)
      .values({
        id: campaignId,
        sellerId: input.actorId,
        marketId: input.market.id,
        subjectKind: "LISTING",
        listingId: draft.listingId,
        currencyCode: ready.charge.currencyCode,
        totalMinor: ready.charge.chargeMinor,
        itemsCount: 1,
        status: "PENDING_PAYMENT",
        paymentStatus: "PROVIDER_PENDING",
        idempotencyKey: `${BIRD_PROVIDER_PREFIX}${draft.id}:${campaignId.slice(0, 8)}`,
        conversationId: draft.conversationId ?? null,
      } as typeof promotionCampaigns.$inferInsert)
      .returning();
    // The price the provider must confirm is snapshotted on the draft with its campaign.
    await tx
      .update(birdCampaigns)
      .set({ campaignId, priceMinor: ready.charge.chargeMinor, priceCurrency: ready.charge.currencyCode, pricingVersion: ready.quote.policyVersion, priceBreakdown: { ...ready.quote, charge: ready.charge, awaitingProvider: provider.key }, updatedAt: now })
      .where(eq(birdCampaigns.id, draft.id));
    return { kind: "PENDING" as const, draft, campaign: campaign as typeof promotionCampaigns.$inferSelect, quote: ready.quote, charge: ready.charge, created: true };
  });
  if (reserved.kind === "REFUSED") return reserved.refusal;
  if (reserved.kind === "DONE") {
    const ended = reserved.draft.endsAt !== null && reserved.draft.endsAt.getTime() <= now.getTime();
    const state = ended || reserved.draft.status === "ENDED" ? "ENDED" : reserved.draft.status === "PAUSED" ? "PAUSED" : reserved.draft.status === "EXHAUSTED" ? "EXHAUSTED" : "ACTIVE";
    const stored = reserved.draft.priceBreakdown as (BirdPriceQuote & { charge?: BirdCharge }) | null;
    const quote = stored && Array.isArray(stored.lines) ? stored : quoteBirdPrice(reserved.draft.durationMinutes);
    return { status: state as "ACTIVE", created: false, campaign: reserved.draft, quote, charge: stored?.charge ?? { kind: "SAME", currencyCode: reserved.draft.priceCurrency ?? quote.currencyCode, chargeMinor: reserved.draft.priceMinor ?? quote.totalMinor, jodMinor: quote.totalMinor }, availableMinor: 0 };
  }
  let campaign = reserved.campaign;
  let checkoutUrl: string;
  if (campaign.paymentReference) checkoutUrl = await provider.checkoutUrl(campaign.paymentReference);
  else {
    let checkout;
    try {
      checkout = await provider.createCheckout({
        promotionId: campaign.id,
        userId: input.actorId,
        currencyCode: campaign.currencyCode,
        priceMinor: campaign.totalMinor,
        scale: input.market.minorUnitScale,
        productRef: BIRD_PLACEMENT,
        title: `حملة جاسم الطائر (${durationLabel(reserved.draft.durationMinutes)})`,
      });
    } catch (error) {
      // No page, no money: release the draft so «موافق» can try again.
      if (reserved.created) await releasePendingBirdPayment(reserved.draft.id, campaign.id, "CHECKOUT_NOT_OPENED");
      throw error;
    }
    const [updated] = await db
      .update(promotionCampaigns)
      .set({ paymentProviderKey: provider.key, paymentReference: checkout.checkoutId, updatedAt: new Date() })
      .where(eq(promotionCampaigns.id, campaign.id))
      .returning();
    campaign = updated as typeof promotionCampaigns.$inferSelect;
    checkoutUrl = checkout.checkoutUrl;
  }
  const [row] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, reserved.draft.id));
  return {
    status: "AWAITING_PAYMENT",
    created: reserved.created,
    campaign: row as CampaignRow,
    quote: reserved.quote,
    charge: reserved.charge,
    checkoutUrl,
    providerName: provider.displayName,
    amountLabel: formatMoneyLabel(campaign.totalMinor, campaign.currencyCode) + chargeNote(provider.key, { minor: campaign.totalMinor, currencyCode: campaign.currencyCode, scale: input.market.minorUnitScale }),
  };
}

/**
 * A pending Bird payment is let go (the draft changed, was cancelled, or no page could open): its
 * campaign is cancelled and the draft forgets it. A payment that still arrives for it is never a
 * start: the campaign is no longer pending, so the provider event becomes a refund review.
 */
async function releasePendingBirdPayment(birdId: string, campaignId: string, code: string, tx?: Tx) {
  const run = async (t: Tx) => {
    await t
      .update(promotionCampaigns)
      .set({ status: "CANCELLED", failureCode: code, updatedAt: new Date() })
      .where(and(eq(promotionCampaigns.id, campaignId), eq(promotionCampaigns.status, "PENDING_PAYMENT")));
    await t
      .update(birdCampaigns)
      .set({ campaignId: null, updatedAt: new Date() })
      .where(and(eq(birdCampaigns.id, birdId), eq(birdCampaigns.campaignId, campaignId), eq(birdCampaigns.status, "DRAFT")));
  };
  return tx ? run(tx) : db.transaction(run);
}

/**
 * Called by the campaign payment handler, inside its transaction, for a verified event of a
 * campaign that belongs to a Bird. Returns null when the campaign is not a Bird's.
 *   PAID     → the draft starts now for its paid duration; if it can no longer run (not a draft,
 *              listing gone, seller restricted) it never starts and the payment is a refund review.
 *   REFUNDED → a full refund ends the Bird.
 *   DISPUTED → a running Bird pauses; a pending one is let go.
 */
export async function birdPaymentEvent(tx: Tx, campaign: { id: string; status: string; sellerId: string; marketId: string; totalMinor: number; currencyCode: string }, type: "PAID" | "REFUNDED" | "DISPUTED", now: Date) {
  const [bird] = (await tx.select().from(birdCampaigns).where(eq(birdCampaigns.campaignId, campaign.id)).for("update")) as CampaignRow[];
  if (!bird) return null;
  if (type === "PAID") {
    const unavailable = async () => {
      if (bird.status !== "DRAFT") return "BIRD_NOT_DRAFT";
      if (bird.priceMinor !== campaign.totalMinor || bird.priceCurrency !== campaign.currencyCode) return "BIRD_PRICE_CHANGED";
      const [listing] = await tx
        .select({ status: offers.status, sellerStatus: users.status })
        .from(offers)
        .innerJoin(users, eq(users.id, offers.sellerId))
        .where(and(eq(offers.id, bird.listingId), eq(offers.sellerId, bird.sellerId), eq(offers.marketId, bird.marketId)));
      if (listing?.status !== "PUBLISHED" || listing.sellerStatus !== "ACTIVE") return "BIRD_LISTING_UNAVAILABLE";
      return null;
    };
    const failure = await unavailable();
    if (failure) {
      if (bird.status === "DRAFT") {
        await tx.update(birdCampaigns).set({ campaignId: null, updatedAt: now }).where(eq(birdCampaigns.id, bird.id));
      }
      return { started: false as const, failure };
    }
    await tx
      .update(birdCampaigns)
      .set({ status: "ACTIVE", startsAt: now, endsAt: new Date(now.getTime() + bird.durationMinutes * 60_000), updatedAt: now })
      .where(eq(birdCampaigns.id, bird.id));
    await recordEvent(tx, { type: "CAMPAIGN_APPROVED", birdCampaignId: bird.id, actorId: bird.sellerId, dedupKey: bird.id, metadata: { totalMinor: campaign.totalMinor, currencyCode: campaign.currencyCode, campaignId: campaign.id, source: "PROVIDER" } });
    return { started: true as const, failure: null };
  }
  const endExposures = () => tx.update(birdExposures).set({ endedAt: now, endReason: "CAMPAIGN_ENDED" }).where(and(eq(birdExposures.birdCampaignId, bird.id), isNull(birdExposures.endedAt)));
  if (type === "REFUNDED") {
    if (bird.status === "DRAFT") await tx.update(birdCampaigns).set({ campaignId: null, updatedAt: now }).where(eq(birdCampaigns.id, bird.id));
    else if (["ACTIVE", "PAUSED", "EXHAUSTED"].includes(bird.status)) {
      await tx.update(birdCampaigns).set({ status: "ENDED", endsAt: bird.startsAt && bird.startsAt > now ? bird.endsAt : now, updatedAt: now }).where(eq(birdCampaigns.id, bird.id));
      await endExposures();
    }
    return { started: false as const, failure: null };
  }
  if (bird.status === "DRAFT") await tx.update(birdCampaigns).set({ campaignId: null, updatedAt: now }).where(eq(birdCampaigns.id, bird.id));
  else if (bird.status === "ACTIVE") {
    await tx.update(birdCampaigns).set({ status: "PAUSED", pausedAt: now, updatedAt: now }).where(eq(birdCampaigns.id, bird.id));
    await endExposures();
  }
  return { started: false as const, failure: null };
}

export async function setBirdCampaignPaused(input: { actorId: string; id: string; paused: boolean; now?: Date }) {
  const now = input.now ?? new Date();
  return db.transaction(async (tx: Tx) => {
    const current = await lockedOwnCampaign(tx, input.actorId, input.id);
    if (input.paused && current.status !== "ACTIVE") throw new BirdError(409, "NOT_ACTIVE", "الحملة ليست نشطة الآن، فلا يوجد ما يُوقف.");
    if (!input.paused && current.status !== "PAUSED") throw new BirdError(409, "NOT_PAUSED", "الحملة ليست موقوفة.");
    if (!input.paused && current.endsAt && current.endsAt <= now) throw new BirdError(409, "ENDED", "انتهت مدة الحملة، فلا تُستأنف.");
    // Pausing never extends the paid window: the run ends at the same time.
    await tx
      .update(birdCampaigns)
      .set({ status: input.paused ? "PAUSED" : "ACTIVE", pausedAt: input.paused ? now : null, updatedAt: now })
      .where(eq(birdCampaigns.id, current.id));
    if (input.paused)
      await tx
        .update(birdExposures)
        .set({ endedAt: now, endReason: "CAMPAIGN_ENDED" })
        .where(and(eq(birdExposures.birdCampaignId, current.id), isNull(birdExposures.endedAt)));
    await recordEvent(tx, { type: input.paused ? "CAMPAIGN_PAUSED" : "CAMPAIGN_RESUMED", birdCampaignId: current.id, actorId: input.actorId, dedupKey: randomUUID() });
    const [row] = await tx.select().from(birdCampaigns).where(eq(birdCampaigns.id, current.id));
    return row as CampaignRow;
  });
}

/** Ends campaigns whose paid window has passed. Idempotent; called on read paths. */
async function settleEnded(tx: Tx, now: Date, filter?: { id?: string; sellerId?: string }) {
  await tx
    .update(birdCampaigns)
    .set({ status: "ENDED", updatedAt: now })
    .where(
      and(
        inArray(birdCampaigns.status, ["ACTIVE", "PAUSED", "EXHAUSTED"]),
        lte(birdCampaigns.endsAt, now),
        ...(filter?.id ? [eq(birdCampaigns.id, filter.id)] : []),
        ...(filter?.sellerId ? [eq(birdCampaigns.sellerId, filter.sellerId)] : []),
      ),
    );
}

export async function loadOwnBirdCampaign(actorId: string, id: string, now = new Date()) {
  await settleEnded(db, now, { id });
  const [row] = await db.select().from(birdCampaigns).where(and(eq(birdCampaigns.id, id), eq(birdCampaigns.sellerId, actorId)));
  return (row as CampaignRow | undefined) ?? null;
}

export async function merchantBirdCampaigns(actorId: string, marketId: string, now = new Date()) {
  await settleEnded(db, now, { sellerId: actorId });
  return (await db
    .select()
    .from(birdCampaigns)
    .where(and(eq(birdCampaigns.sellerId, actorId), eq(birdCampaigns.marketId, marketId), ne(birdCampaigns.status, "CANCELLED")))
    .orderBy(desc(birdCampaigns.createdAt))
    .limit(20)) as CampaignRow[];
}

export async function openBirdDraftFor(actorId: string, conversationId: string) {
  const [row] = await db
    .select()
    .from(birdCampaigns)
    .where(and(eq(birdCampaigns.sellerId, actorId), eq(birdCampaigns.conversationId, conversationId), eq(birdCampaigns.status, "DRAFT")))
    .orderBy(desc(birdCampaigns.updatedAt))
    .limit(1);
  return (row as CampaignRow | undefined) ?? null;
}

export async function cancelBirdDraft(actorId: string, id: string) {
  return db.transaction(async (tx: Tx) => {
    const current = await lockedOwnCampaign(tx, actorId, id);
    if (current.status !== "DRAFT") throw new BirdError(409, "NOT_DRAFT", "الحملة مدفوعة؛ يمكنك إيقافها مؤقتًا فقط.");
    // A payment still pending is let go first: if it arrives later it is a refund review, never a start.
    if (current.campaignId) await releasePendingBirdPayment(current.id, current.campaignId, "DRAFT_CANCELLED", tx);
    await tx.update(birdCampaigns).set({ status: "CANCELLED", updatedAt: new Date() }).where(eq(birdCampaigns.id, id));
    return true;
  });
}

// ─── Merchant card (server state → card) ─────────────────────────────────────

export type BirdMerchantCard = {
  kind: "BIRD_CAMPAIGN";
  id: string;
  status: string;
  statusLabel: string;
  productTitle: string;
  mechanic: BirdMechanic;
  mechanicLabel: string;
  questions: { prompt: string; hint?: string; answersCount: number }[];
  /** The line in the cloud from the bird's beak, as people see it, and whether the seller wrote it. */
  invite: { text: string; own: boolean };
  reward: { kind: BirdRewardKind | null; kindLabel: string | null; label: string | null; valueLabel: string | null };
  winners: { total: number | null; unlimited: boolean; issued: number; remaining: number | null };
  maxAttempts: number;
  duration: { minutes: number; label: string };
  price: { lines: { label: string; quantity: number; amountLabel: string }[]; totalMinor: number; totalLabel: string; roundedUp: boolean; cheaperHint: string | null };
  /**
   * What the wallet is charged. In a JOD market it is the price itself; elsewhere the JOD price
   * converted at the policy's rate (kept fixed for 30 minutes once shown), or NO_RATE (refused).
   */
  charge: {
    kind: BirdCharge["kind"];
    currencyCode: string;
    chargeMinor: number | null;
    chargeLabel: string | null;
    rateLabel: string | null;
    lockedUntil: string | null;
    note: string | null;
  };
  wallet: { status: "AVAILABLE" | "UNAVAILABLE"; availableLabel: string | null; shortfallLabel: string | null };
  missing: { key: string; label: string }[];
  window: { startsAt: string | null; endsAt: string | null };
  rulesVersion: number;
  canApprove: boolean;
  canPause: boolean;
  canResume: boolean;
  sandboxNote: string;
  /**
   * PR-A4: how «موافق» pays. PROVIDER: the provider's page for the server price, and the Bird starts
   * only on its signed payment; `pending` while a page is open for this draft. WALLET: the sandbox
   * wallet, as before.
   */
  payment: { mode: "PROVIDER" | "WALLET"; providerName: string | null; pending: boolean; checkoutUrl: string | null };
  updatedAt: string;
};

export async function birdMerchantCard(campaign: CampaignRow, market: Market, now = new Date(), checkoutUrl: string | null = null): Promise<BirdMerchantCard> {
  const { promotionPaymentAvailability } = await import("../promotion-payments");
  const availability = await promotionPaymentAvailability(market as any);
  const provider = availability.available ? availability : null;
  const facts = await subjectFacts(db, campaign);
  const draftState = campaign.status === "DRAFT";
  const snapshotted = !draftState || Boolean(campaign.campaignId);
  const stored = snapshotted ? (campaign.priceBreakdown as (BirdPriceQuote & { charge?: BirdCharge }) | null) : null;
  const quote = stored && Array.isArray(stored.lines) ? stored : quoteBirdPrice(campaign.durationMinutes);
  let charge: BirdCharge;
  let lockedUntil: string | null = null;
  if (snapshotted && stored?.charge) {
    charge = stored.charge;
  } else if (!draftState) {
    charge = { kind: "SAME", currencyCode: campaign.priceCurrency ?? quote.currencyCode, chargeMinor: campaign.priceMinor ?? quote.totalMinor, jodMinor: quote.totalMinor };
  } else {
    charge = (await chargeNow(db, campaign, market)).charge;
    const lock = charge.kind === "CONVERTED" ? freshLock(campaign.priceBreakdown, { currencyCode: charge.currencyCode, durationMinutes: campaign.durationMinutes, jodMinor: quote.totalMinor, now }) : null;
    if (lock) {
      charge = chargeFromLock(lock);
      lockedUntil = new Date(Date.parse(lock.lockedAt) + BIRD_FX_LOCK_MS).toISOString();
    }
  }
  const wallet = await readAdWallet(campaign.sellerId, market);
  const missing = draftMissing(campaign);
  const stages = ((campaign.rules ?? {}) as BirdRules).stages ?? [];
  const chargeMinor = charge.kind === "NO_RATE" ? null : charge.chargeMinor;
  const walletMoney = (minor: number) => formatMoneyLabel(minor, market.currencyCode);
  const shortfall = wallet.status === "AVAILABLE" && chargeMinor !== null ? Math.max(0, chargeMinor - wallet.availableMinor) : null;
  return {
    kind: "BIRD_CAMPAIGN",
    id: campaign.id,
    status: campaign.status,
    statusLabel: STATUS_LABELS[campaign.status] ?? campaign.status,
    productTitle: facts.productTitle,
    mechanic: campaign.mechanic as BirdMechanic,
    mechanicLabel: MECHANIC_LABELS[campaign.mechanic as BirdMechanic] ?? campaign.mechanic,
    // The merchant sees their own questions; accepted answers are never sent, only their count.
    questions: stages.map((stage) => ({ prompt: stage.prompt, ...(stage.hint ? { hint: stage.hint } : {}), answersCount: stage.answers.length })),
    invite: { text: birdInvite(facts, campaign.rules), own: Boolean(((campaign.rules ?? {}) as BirdRules).invite) },
    reward: {
      kind: (campaign.rewardKind as BirdRewardKind | null) ?? null,
      kindLabel: campaign.rewardKind ? REWARD_KIND_LABELS[campaign.rewardKind as BirdRewardKind] : null,
      label: campaign.rewardLabel ?? null,
      valueLabel: campaign.rewardKind === "CASH" && campaign.rewardValueMinor ? cashLabel(campaign.rewardValueMinor, campaign.rewardCurrency) : null,
    },
    winners: { total: campaign.inventoryTotal ?? null, unlimited: campaign.unlimited, issued: campaign.issuedCount, remaining: remainingOf(campaign) },
    maxAttempts: campaign.maxAttempts,
    duration: { minutes: campaign.durationMinutes, label: durationLabel(campaign.durationMinutes) },
    price: {
      lines: quote.lines.map((line) => ({ label: line.label, quantity: line.quantity, amountLabel: formatJod(line.amountMinor) })),
      totalMinor: quote.totalMinor,
      totalLabel: formatJod(quote.totalMinor),
      roundedUp: quote.roundedUp,
      cheaperHint: quote.cheaperFullDays ? `اختيار ${durationLabel(quote.cheaperFullDays.days * 24 * 60)} كاملة أرخص: ${formatJod(quote.cheaperFullDays.totalMinor)}.` : null,
    },
    charge: {
      kind: charge.kind,
      currencyCode: charge.currencyCode,
      chargeMinor,
      chargeLabel: chargeMinor === null ? null : formatMoneyLabel(chargeMinor, charge.currencyCode),
      rateLabel: charge.kind === "CONVERTED" ? rateLabel(charge.perJod, charge.currencyCode) : null,
      lockedUntil,
      note:
        charge.kind === "NO_RATE"
          ? `لا يوجد بعد سعر صرف معتمد لعملة ${charge.currencyCode}، فلا يمكن اعتماد الحملة في هذا السوق الآن.`
          : charge.kind === "CONVERTED"
            ? draftState
              ? `السعر بالدينار الأردني، ويُخصم ما يعادله بعملة محفظتك.${lockedUntil ? " المبلغ ثابت لمدة 30 دقيقة من عرضه." : ""}`
              : "خُصم ما يعادل السعر بعملة محفظتك."
            : null,
    },
    wallet: {
      status: wallet.status,
      availableLabel: wallet.status === "AVAILABLE" ? walletMoney(wallet.availableMinor) : null,
      shortfallLabel: shortfall ? walletMoney(shortfall) : null,
    },
    missing: missing.map((key) => ({ key, label: MISSING_LABELS[key]! })),
    window: { startsAt: campaign.startsAt?.toISOString() ?? null, endsAt: campaign.endsAt?.toISOString() ?? null },
    rulesVersion: campaign.rulesVersion,
    canApprove: draftState && !missing.length && (provider ? true : shortfall === 0) && charge.kind !== "NO_RATE" && campaign.marketId === market.id,
    canPause: campaign.status === "ACTIVE",
    canResume: campaign.status === "PAUSED",
    sandboxNote: provider
      ? `الدفع في صفحة ${provider.displayName} الآمنة بسعر الخادم. لا يبدأ الطائر إلا بعد وصول تأكيد الدفع، دون تجديد تلقائي. الجوائز يسلّمها المتجر عند الاسترداد ولا تمر بجاسم.`
      : walletCopy("دفع تجريبي من محفظة إعلانات جاسم (Sandbox): لا تُحوّل أموال حقيقية. الجوائز يسلّمها المتجر عند الاسترداد ولا تُموَّل من أي محفظة."),
    payment: { mode: provider ? "PROVIDER" : "WALLET", providerName: provider?.displayName ?? null, pending: draftState && Boolean(campaign.campaignId), checkoutUrl: draftState ? checkoutUrl : null },
    updatedAt: campaign.updatedAt.toISOString(),
  };
}

// ─── Merchant stats ──────────────────────────────────────────────────────────

export type BirdStats = {
  impressions: number;
  uniqueViewers: number;
  manualStarts: number;
  dismissals: number;
  expiries: number;
  correctAnswers: number;
  wrongAnswers: number;
  winners: number;
  remaining: number | null;
  redeemed: number;
  verifyFailures: number;
};

export async function birdCampaignStats(actorId: string, id: string): Promise<BirdStats> {
  const campaign = await loadOwnBirdCampaign(actorId, id);
  if (!campaign) throw new BirdError(404, "NOT_FOUND", "الحملة غير موجودة.");
  return statsOf(campaign);
}

/** Aggregate counts only: no viewer, winner or contact is named. */
async function statsOf(campaign: CampaignRow): Promise<BirdStats> {
  const id = campaign.id;
  const rows = await db
    .select({ type: birdEvents.eventType, n: count(), viewers: countDistinct(birdEvents.viewerKey) })
    .from(birdEvents)
    .where(eq(birdEvents.birdCampaignId, id))
    .groupBy(birdEvents.eventType);
  const n = (type: BirdEventType) => Number(rows.find((row) => row.type === type)?.n ?? 0);
  const [{ redeemed }] = await db.select({ redeemed: count() }).from(birdRewards).where(and(eq(birdRewards.birdCampaignId, id), eq(birdRewards.status, "REDEEMED")));
  return {
    impressions: n("IMPRESSION"),
    uniqueViewers: Number(rows.find((row) => row.type === "IMPRESSION")?.viewers ?? 0),
    manualStarts: n("MANUAL_START"),
    dismissals: n("DISMISS"),
    expiries: n("EXPIRE"),
    correctAnswers: n("ANSWER_CORRECT"),
    wrongAnswers: n("ANSWER_WRONG"),
    winners: campaign.issuedCount,
    remaining: remainingOf(campaign),
    redeemed: Number(redeemed),
    verifyFailures: n("VERIFY_FAIL"),
  };
}

// ─── Players: serving, manual discovery, answers ────────────────────────────

export type BirdQuestionView = { stage: number; totalStages: number; prompt: string | null; hint: string | null; claim: boolean };
export type BirdView = {
  exposureId: string;
  mode: "AUTO" | "MANUAL";
  expiresAt: string;
  /** Milliseconds left by the server's clock when this view was built; the page counts down from it. */
  msLeft: number;
  /** False while the bird still flies: its round opens, and its time to answer starts, at the tap. */
  opened: boolean;
  invite: string;
  sponsoredLabel: string;
  campaign: { id: string; advertiser: string; productTitle: string; listingId: string };
  message: string;
  rewardLabel: string;
  remaining: number | null;
  attemptsLeft: number;
  question: BirdQuestionView;
};

function questionView(campaign: CampaignRow, stage: number): BirdQuestionView {
  const stages = ((campaign.rules ?? {}) as BirdRules).stages ?? [];
  if (!stages.length) return { stage: 0, totalStages: 0, prompt: null, hint: null, claim: true };
  const clamped = Math.max(0, Math.min(stage, stages.length - 1));
  const current = stages[clamped]!;
  return { stage: clamped, totalStages: stages.length, prompt: current.prompt, hint: current.hint ?? null, claim: false };
}

/** An automatic bird keeps its first 60 seconds exactly until it is tapped; a tap moves the deadline. */
const exposureOpened = (exposure: Pick<typeof birdExposures.$inferSelect, "mode" | "shownAt" | "expiresAt">) =>
  exposure.mode !== "AUTO" || exposure.expiresAt.getTime() - exposure.shownAt.getTime() !== BIRD_AUTO_VISIBLE_MS;

async function viewOf(tx: Tx, exposure: typeof birdExposures.$inferSelect, campaign: CampaignRow, participation: { attemptsUsed: number; stage: number } | null, now: Date): Promise<BirdView> {
  const facts = await subjectFacts(tx, campaign);
  return {
    exposureId: exposure.id,
    mode: exposure.mode as "AUTO" | "MANUAL",
    expiresAt: exposure.expiresAt.toISOString(),
    msLeft: Math.max(0, exposure.expiresAt.getTime() - now.getTime()),
    opened: exposureOpened(exposure),
    invite: birdInvite(facts, campaign.rules),
    sponsoredLabel: BIRD_SPONSORED_LABEL,
    campaign: { id: campaign.id, advertiser: facts.advertiser, productTitle: facts.productTitle, listingId: campaign.listingId },
    message: birdMessage(campaign, facts),
    rewardLabel: rewardLine(campaign),
    remaining: remainingOf(campaign),
    attemptsLeft: Math.max(0, campaign.maxAttempts - (participation?.attemptsUsed ?? 0)),
    question: questionView(campaign, participation?.stage ?? 0),
  };
}

const userLock = (tx: Tx, userId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`jassim-bird-user:${userId}`}))`);

/** Ends this user's open exposures whose time has passed; the cooldown counts from `expires_at`. */
async function expireStale(tx: Tx, userId: string, now: Date) {
  const stale = await tx
    .select({ id: birdExposures.id, birdCampaignId: birdExposures.birdCampaignId, expiresAt: birdExposures.expiresAt })
    .from(birdExposures)
    .where(and(eq(birdExposures.userId, userId), isNull(birdExposures.endedAt), lte(birdExposures.expiresAt, now)));
  for (const row of stale) {
    await tx.update(birdExposures).set({ endedAt: row.expiresAt, endReason: "EXPIRED" }).where(and(eq(birdExposures.id, row.id), isNull(birdExposures.endedAt)));
    await recordEvent(tx, { type: "EXPIRE", birdCampaignId: row.birdCampaignId, viewerId: userId, dedupKey: row.id });
  }
}

/** When the next automatic bird may appear for this user, or null when nothing holds it back. */
async function cooldownUntil(tx: Tx, userId: string): Promise<Date | null> {
  const [last] = await tx
    .select({ endedAt: birdExposures.endedAt })
    .from(birdExposures)
    // A round the merchant ended (pause, edit, stop) is not the viewer's round: it starts no cooldown.
    .where(and(eq(birdExposures.userId, userId), eq(birdExposures.mode, "AUTO"), sql`${birdExposures.endedAt} IS NOT NULL`, ne(birdExposures.endReason, "CAMPAIGN_ENDED")))
    .orderBy(desc(birdExposures.endedAt))
    .limit(1);
  return last?.endedAt ? new Date(last.endedAt.getTime() + BIRD_COOLDOWN_MS) : null;
}

/** Whether a round already on screen may still be answered: the checks `answerBird` applies. */
async function roundStillPlayable(tx: Tx, campaign: CampaignRow | undefined, exposure: { rulesVersion: number }, now: Date) {
  if (!campaign || !(campaign.status === "ACTIVE" || campaign.status === "EXHAUSTED") || !campaign.endsAt || campaign.endsAt <= now) return false;
  if (campaign.rulesVersion !== exposure.rulesVersion) return false;
  const [listing] = await tx.select({ status: offers.status }).from(offers).where(eq(offers.id, campaign.listingId));
  return listing?.status === "PUBLISHED" && !(await listingsStoppedByReview([campaign.listingId])).has(campaign.listingId);
}

/** Campaigns this user may play now: live, in window, stock left, not their own, still published. */
async function playableCampaigns(tx: Tx, userId: string, market: Market, now: Date) {
  // The filters below run on pages of live campaigns, so a page of campaigns this user cannot play
  // (already played, unpublished, stopped by review, the employer's) never hides a newer playable one.
  const playable: CampaignRow[] = [];
  for (let page = 0; page < PLAYABLE_PAGES && playable.length < PLAYABLE_PAGE_SIZE; page += 1) {
    const rows = await liveCampaignPage(tx, userId, market, now, page);
    playable.push(...(await playableOf(tx, userId, rows, now)));
    if (rows.length < PLAYABLE_PAGE_SIZE) break;
  }
  return playable.slice(0, PLAYABLE_PAGE_SIZE);
}

const PLAYABLE_PAGE_SIZE = 50;
const PLAYABLE_PAGES = 20;

async function liveCampaignPage(tx: Tx, userId: string, market: Market, now: Date, page: number) {
  return (await tx
    .select()
    .from(birdCampaigns)
    .where(
      and(
        eq(birdCampaigns.marketId, market.id),
        eq(birdCampaigns.status, "ACTIVE"),
        lte(birdCampaigns.startsAt, now),
        gt(birdCampaigns.endsAt, now),
        ne(birdCampaigns.sellerId, userId),
        or(eq(birdCampaigns.unlimited, true), lt(birdCampaigns.issuedCount, birdCampaigns.inventoryTotal)),
      ),
    )
    .orderBy(asc(birdCampaigns.startsAt), asc(birdCampaigns.id))
    .limit(PLAYABLE_PAGE_SIZE)
    .offset(page * PLAYABLE_PAGE_SIZE)) as CampaignRow[];
}

async function playableOf(tx: Tx, userId: string, rows: CampaignRow[], now: Date) {
  if (!rows.length) return [];
  const listingIds = rows.map((row) => row.listingId);
  const published = new Set(
    (await tx.select({ id: offers.id }).from(offers).where(and(inArray(offers.id, listingIds), eq(offers.status, "PUBLISHED")))).map((row: { id: string }) => row.id),
  );
  const stopped = await listingsStoppedByReview(listingIds);
  const done = new Set(
    (
      await tx
        .select({ id: birdParticipations.birdCampaignId })
        .from(birdParticipations)
        .where(and(eq(birdParticipations.userId, userId), inArray(birdParticipations.birdCampaignId, rows.map((row) => row.id)), ne(birdParticipations.status, "PLAYING")))
    ).map((row: { id: string }) => row.id),
  );
  // The advertiser's own employees do not play the advertiser's campaigns.
  const employers = new Set(
    (
      await tx
        .select({ sellerId: businessDelegations.grantorActorId, capabilities: businessDelegations.capabilities, expiresAt: businessDelegations.expiresAt })
        .from(businessDelegations)
        .where(and(eq(businessDelegations.employeeUserId, userId), eq(businessDelegations.status, "ACTIVE"), inArray(businessDelegations.grantorActorId, rows.map((row) => row.sellerId))))
    )
      .filter((grant: { capabilities: unknown; expiresAt: Date }) => grant.expiresAt > now && (grant.capabilities as string[]).some((c) => (BIRD_STAFF_CAPABILITIES as readonly string[]).includes(c)))
      .map((grant: { sellerId: string }) => grant.sellerId),
  );
  return rows.filter((row) => published.has(row.listingId) && !stopped.has(row.listingId) && !done.has(row.id) && !employers.has(row.sellerId));
}

export type BirdServe =
  | { status: "SHOW"; bird: BirdView }
  | { status: "NONE"; reason: "HIDDEN" | "COOLDOWN" | "NO_CAMPAIGN" | "DISABLED"; cooldownUntil?: string; cooldownMsLeft?: number };

/**
 * The automatic bird for a signed-in user. Atomic per user: two tabs or two devices asking at the
 * same moment get the same open bird or one NONE; never two birds and never a skipped cooldown.
 */
export async function serveAutomaticBird(input: { userId: string; market: Market; now?: Date; onRequest?: boolean }): Promise<BirdServe> {
  if (!jassimBirdEnabled()) return { status: "NONE", reason: "DISABLED" };
  const now = input.now ?? new Date();
  if (!(await adAudienceFor(input.userId, input.market.id, BIRD_PLACEMENT)).allowed) return { status: "NONE", reason: "HIDDEN" };
  return db.transaction(async (tx: Tx) => {
    await userLock(tx, input.userId);
    await settleEnded(tx, now);
    await expireStale(tx, input.userId, now);
    const [open] = await tx
      .select()
      .from(birdExposures)
      .where(and(eq(birdExposures.userId, input.userId), eq(birdExposures.mode, "AUTO"), isNull(birdExposures.endedAt)))
      .limit(1);
    if (open) {
      const [campaign] = (await tx.select().from(birdCampaigns).where(eq(birdCampaigns.id, open.birdCampaignId))) as CampaignRow[];
      // The same test an answer meets: a round whose campaign has ended, changed its question or lost
      // its listing is not shown as playable. It ends as the merchant's (no cooldown) and serving
      // goes on to another campaign.
      if (await roundStillPlayable(tx, campaign, open, now)) {
        const [participation] = await tx
          .select()
          .from(birdParticipations)
          .where(and(eq(birdParticipations.birdCampaignId, open.birdCampaignId), eq(birdParticipations.userId, input.userId)));
        return { status: "SHOW", bird: await viewOf(tx, open, campaign!, participation ?? null, now) } as const;
      }
      await endExposure(tx, open.id, now, "CAMPAIGN_ENDED");
    }
    const requested = input.onRequest === true && birdOnRequestEnabled();
    const until = requested ? null : await cooldownUntil(tx, input.userId);
    // The time left is given as the server counts it, so a page on a clock that differs waits it out.
    if (until && until > now) return { status: "NONE", reason: "COOLDOWN", cooldownUntil: until.toISOString(), cooldownMsLeft: until.getTime() - now.getTime() } as const;
    const candidates = await playableCampaigns(tx, input.userId, input.market, now);
    if (!candidates.length) return { status: "NONE", reason: "NO_CAMPAIGN" } as const;
    // Rotation, not ranking: the campaign this user saw least recently goes first; ties are random.
    const seen = await tx
      .select({ id: birdExposures.birdCampaignId, last: sql<Date>`max(${birdExposures.shownAt})` })
      .from(birdExposures)
      .where(and(eq(birdExposures.userId, input.userId), inArray(birdExposures.birdCampaignId, candidates.map((row) => row.id))))
      .groupBy(birdExposures.birdCampaignId);
    const lastSeen = new Map<string, number>(seen.map((row: { id: string; last: Date | string }) => [row.id, new Date(row.last).getTime()] as [string, number]));
    const ordered = candidates
      .map((row) => ({ row, last: lastSeen.get(row.id) ?? -1, tie: Math.random() }))
      .sort((a, b) => a.last - b.last || a.tie - b.tie);
    const campaign = ordered[0]!.row;
    const exposure = {
      id: randomUUID(),
      userId: input.userId,
      birdCampaignId: campaign.id,
      mode: "AUTO",
      shownAt: now,
      expiresAt: new Date(now.getTime() + BIRD_AUTO_VISIBLE_MS),
      endedAt: null,
      endReason: null,
      rulesVersion: campaign.rulesVersion,
    };
    await tx.insert(birdExposures).values(exposure);
    await recordEvent(tx, { type: "IMPRESSION", birdCampaignId: campaign.id, viewerId: input.userId, dedupKey: exposure.id, metadata: { mode: "AUTO", ...(requested ? { requested: true } : {}) } });
    const [participation] = await tx
      .select()
      .from(birdParticipations)
      .where(and(eq(birdParticipations.birdCampaignId, campaign.id), eq(birdParticipations.userId, input.userId)));
    return { status: "SHOW", bird: await viewOf(tx, exposure as typeof birdExposures.$inferSelect, campaign, participation ?? null, now) } as const;
  });
}

export type BirdGuestServe =
  | { status: "SHOW"; teaser: { campaignId: string; advertiser: string; productTitle: string; rewardLabel: string; sponsoredLabel: string; invite: string; message: string; signupMessage: string } }
  | { status: "NONE"; reason: "DISABLED" | "COOLDOWN" | "NO_CAMPAIGN"; cooldownMsLeft?: number };

export const GUEST_BIRD_TAP_MESSAGE = "سجّل مجانًا لتلعب هذا التحدي وتربح جائزته. لن تُحسب عليك أي محاولة، وبعد التسجيل يفتح لك التحدي نفسه.";

/**
 * PR-A9: the automatic bird for a visitor. Read-only: no exposure, no participation, no attempt and no
 * question are given to a visitor; only the campaign's public face, at most once per 3-hour window per
 * visitor (the shared rate-limit table, keyed by the server-issued guest id).
 */
export async function serveGuestBird(input: { guestKey: string; market: Market; now?: Date }): Promise<BirdGuestServe> {
  if (!birdOnRequestEnabled()) return { status: "NONE", reason: "DISABLED" };
  const now = input.now ?? new Date();
  await settleEnded(db, now);
  const candidates = await playableCampaigns(db, "guest:none", input.market, now);
  if (!candidates.length) return { status: "NONE", reason: "NO_CAMPAIGN" };
  const { AUTH_RATE_LIMIT_SCOPE, consumeRateLimit } = await import("../auth-rate-limiter");
  const blocked = await consumeRateLimit([{ scope: AUTH_RATE_LIMIT_SCOPE.birdGuest, value: input.guestKey }], BIRD_COOLDOWN_MS / 1000, 1);
  if (blocked) return { status: "NONE", reason: "COOLDOWN", cooldownMsLeft: blocked.retryAfterSeconds * 1000 };
  const campaign = candidates[Math.floor(Math.random() * candidates.length)]!;
  const facts = await subjectFacts(db, campaign);
  return {
    status: "SHOW",
    teaser: {
      campaignId: campaign.id,
      advertiser: facts.advertiser,
      productTitle: facts.productTitle,
      rewardLabel: rewardLine(campaign),
      sponsoredLabel: BIRD_SPONSORED_LABEL,
      invite: birdInvite(facts, campaign.rules),
      message: birdMessage(campaign, facts),
      signupMessage: GUEST_BIRD_TAP_MESSAGE,
    },
  };
}

export type BirdManualCard = {
  position: number;
  id: string;
  advertiser: string;
  productTitle: string;
  listingId: string;
  mechanicLabel: string;
  rewardLabel: string;
  remaining: number | null;
  total: number | null;
  endsAt: string;
  message: string;
};

/** The user asked Jassim for Bird campaigns: the real, playable ones. Nothing starts here. */
/** `only` keeps the campaigns of a named store or product; `ids` re-reads a list that was already shown. */
export async function listManualBirdCampaigns(input: { userId: string; market: Market; now?: Date; record?: boolean; ids?: string[]; only?: (facts: { advertiser: string; productTitle: string }) => boolean }): Promise<BirdManualCard[]> {
  if (!jassimBirdEnabled()) return [];
  const now = input.now ?? new Date();
  await settleEnded(db, now);
  const playable = await playableCampaigns(db, input.userId, input.market, now);
  const rows = input.ids ? playable.filter((row) => input.ids!.includes(row.id)) : playable;
  const cards: BirdManualCard[] = [];
  for (const row of rows) {
    if (cards.length === 6) break;
    const facts = await subjectFacts(db, row);
    if (input.only && !input.only(facts)) continue;
    cards.push({
      position: cards.length + 1,
      id: row.id,
      advertiser: facts.advertiser,
      productTitle: facts.productTitle,
      listingId: row.listingId,
      mechanicLabel: MECHANIC_LABELS[row.mechanic as BirdMechanic] ?? row.mechanic,
      rewardLabel: rewardLine(row),
      remaining: remainingOf(row),
      total: row.inventoryTotal ?? null,
      endsAt: row.endsAt!.toISOString(),
      message: birdMessage(row, facts),
    });
    // A reloaded card re-reads what is still playable without counting a new list view.
    if (input.record !== false)
      await recordEvent(db, { type: "MANUAL_LIST", birdCampaignId: row.id, viewerId: input.userId, dedupKey: `${row.id}:${input.userId}:${Math.floor(now.getTime() / 60_000)}` });
  }
  return cards;
}

/** The user picked one campaign from the cards. A MANUAL exposure: the cooldown is untouched. */
export async function startManualBird(input: { userId: string; market: Market; birdCampaignId: string; now?: Date }): Promise<BirdView> {
  if (!jassimBirdEnabled()) throw new BirdError(404, "DISABLED", "حملات جاسم الطائر غير مفعلة.");
  const now = input.now ?? new Date();
  return db.transaction(async (tx: Tx) => {
    await userLock(tx, input.userId);
    await settleEnded(tx, now);
    await expireStale(tx, input.userId, now);
    const playable = await playableCampaigns(tx, input.userId, input.market, now);
    const campaign = playable.find((row) => row.id === input.birdCampaignId);
    if (!campaign) throw new BirdError(409, "NOT_PLAYABLE", "هذه الحملة لم تعد متاحة لك (انتهت، أو نفدت جوائزها، أو شاركت فيها).");
    const [open] = await tx
      .select()
      .from(birdExposures)
      .where(and(eq(birdExposures.userId, input.userId), eq(birdExposures.birdCampaignId, campaign.id), eq(birdExposures.mode, "MANUAL"), isNull(birdExposures.endedAt)))
      .limit(1);
    const [participation] = await tx
      .select()
      .from(birdParticipations)
      .where(and(eq(birdParticipations.birdCampaignId, campaign.id), eq(birdParticipations.userId, input.userId)));
    if (open) return viewOf(tx, open, campaign, participation ?? null, now);
    const exposure = {
      id: randomUUID(),
      userId: input.userId,
      birdCampaignId: campaign.id,
      mode: "MANUAL",
      shownAt: now,
      expiresAt: new Date(now.getTime() + BIRD_MANUAL_VISIBLE_MS),
      endedAt: null,
      endReason: null,
      rulesVersion: campaign.rulesVersion,
    };
    await tx.insert(birdExposures).values(exposure);
    await recordEvent(tx, { type: "MANUAL_START", birdCampaignId: campaign.id, viewerId: input.userId, dedupKey: exposure.id });
    return viewOf(tx, exposure as typeof birdExposures.$inferSelect, campaign, participation ?? null, now);
  });
}

async function lockedOpenExposure(tx: Tx, userId: string, exposureId: string, now: Date) {
  await userLock(tx, userId);
  await expireStale(tx, userId, now);
  const [exposure] = await tx.select().from(birdExposures).where(eq(birdExposures.id, exposureId)).for("update");
  if (!exposure || exposure.userId !== userId) throw new BirdError(404, "NOT_FOUND", "انتهى ظهور الطائر.");
  return exposure as typeof birdExposures.$inferSelect;
}

async function endExposure(tx: Tx, exposureId: string, now: Date, reason: string) {
  await tx.update(birdExposures).set({ endedAt: now, endReason: reason }).where(and(eq(birdExposures.id, exposureId), isNull(birdExposures.endedAt)));
}

/**
 * The live view of one of this user's own exposures (a reloaded card or overlay), or null when it
 * has ended, expired or is not theirs. Reading it never starts, extends or ends anything.
 */
export async function exposureViewFor(input: { userId: string; exposureId: string; now?: Date }): Promise<BirdView | null> {
  const now = input.now ?? new Date();
  const [exposure] = await db.select().from(birdExposures).where(eq(birdExposures.id, input.exposureId));
  if (!exposure || exposure.userId !== input.userId || exposure.endedAt || exposure.expiresAt.getTime() <= now.getTime()) return null;
  const [campaign] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, exposure.birdCampaignId));
  if (!campaign || !(campaign.status === "ACTIVE" || campaign.status === "EXHAUSTED") || (campaign.endsAt && campaign.endsAt <= now)) return null;
  const [listing] = await db.select({ status: offers.status }).from(offers).where(eq(offers.id, campaign.listingId));
  if (listing?.status !== "PUBLISHED" || (await listingsStoppedByReview([campaign.listingId])).has(campaign.listingId)) return null;
  const [participation] = await db
    .select()
    .from(birdParticipations)
    .where(and(eq(birdParticipations.birdCampaignId, campaign.id), eq(birdParticipations.userId, input.userId)));
  return viewOf(db, exposure as typeof birdExposures.$inferSelect, campaign as CampaignRow, participation ?? null, now);
}

/**
 * An answer written after its round's time ran out (within ten minutes): the person is told so instead of
 * having it read as a new request. Any other sentence is left to the conversation.
 */
export async function birdAnswerCameLate(input: { userId: string; exposureId: string; answer: string; now?: Date }): Promise<boolean> {
  const now = (input.now ?? new Date()).getTime();
  const [exposure] = await db.select().from(birdExposures).where(and(eq(birdExposures.id, input.exposureId), eq(birdExposures.userId, input.userId)));
  if (!exposure || (exposure.endedAt && exposure.endReason !== "EXPIRED")) return false;
  const since = now - exposure.expiresAt.getTime();
  if (since < 0 || since > 10 * 60_000) return false;
  const [campaign] = await db.select({ rules: birdCampaigns.rules }).from(birdCampaigns).where(eq(birdCampaigns.id, exposure.birdCampaignId));
  const answer = normalizeBirdAnswer(input.answer);
  return (((campaign?.rules ?? {}) as BirdRules).stages ?? []).some((stage) => (stage.answers ?? []).includes(answer));
}

/** The round this person opened from the listed campaigns and has not finished, if it still runs. */
export async function openManualRound(input: { userId: string; campaignIds: string[]; now?: Date }): Promise<string | undefined> {
  const [row] = await db.select({ id: birdExposures.id }).from(birdExposures)
    .where(and(eq(birdExposures.userId, input.userId), eq(birdExposures.mode, "MANUAL"), inArray(birdExposures.birdCampaignId, input.campaignIds), isNull(birdExposures.endedAt), gt(birdExposures.expiresAt, input.now ?? new Date())))
    .orderBy(desc(birdExposures.shownAt)).limit(1);
  return row && (await exposureViewFor({ userId: input.userId, exposureId: row.id })) ? row.id : undefined;
}

/**
 * The person tapped the flying bird: its round opens with a full 60 seconds to answer. Once per bird:
 * a second tap, or a repeated request, reads the same round and adds no time.
 */
export async function openBird(input: { userId: string; exposureId: string; now?: Date }): Promise<BirdView | null> {
  const now = input.now ?? new Date();
  await db.transaction(async (tx: Tx) => {
    const exposure = await lockedOpenExposure(tx, input.userId, input.exposureId, now);
    if (exposure.endedAt || exposureOpened(exposure)) return;
    const expiresAt = new Date(Math.max(now.getTime(), exposure.shownAt.getTime() + 1) + BIRD_AUTO_VISIBLE_MS);
    await tx.update(birdExposures).set({ expiresAt }).where(eq(birdExposures.id, exposure.id));
    await recordEvent(tx, { type: "OPEN", birdCampaignId: exposure.birdCampaignId, viewerId: input.userId, dedupKey: exposure.id });
  });
  return exposureViewFor(input);
}

export async function dismissBird(input: { userId: string; exposureId: string; now?: Date }) {
  const now = input.now ?? new Date();
  return db.transaction(async (tx: Tx) => {
    const exposure = await lockedOpenExposure(tx, input.userId, input.exposureId, now);
    if (!exposure.endedAt) {
      await endExposure(tx, exposure.id, now, "DISMISSED");
      await recordEvent(tx, { type: "DISMISS", birdCampaignId: exposure.birdCampaignId, viewerId: input.userId, dedupKey: exposure.id });
    }
    const until = exposure.mode === "AUTO" ? await cooldownUntil(tx, input.userId) : null;
    return { ended: true, cooldownUntil: until?.toISOString() ?? null };
  });
}

export type BirdAnswerOutcome =
  | { outcome: "WRONG"; message: string; attemptsLeft: number; cooldownUntil: string | null }
  | { outcome: "NEXT_QUESTION"; message: string; bird: BirdView }
  | { outcome: "STAGE_COMPLETE"; message: string; cooldownUntil: string | null }
  | { outcome: "WON"; message: string; rewardId: string; cooldownUntil: string | null }
  | { outcome: "SOLD_OUT"; message: string; cooldownUntil: string | null };

/**
 * One answer. Idempotent per (user, idempotencyKey): a retried request returns the outcome already
 * recorded and never consumes a second attempt or a second reward. The campaign row is locked for
 * the reward allocation, so the last reward goes to exactly one winner.
 */
export async function answerBird(input: { userId: string; exposureId: string; answer: string; idempotencyKey: string; now?: Date }): Promise<BirdAnswerOutcome> {
  const now = input.now ?? new Date();
  const key = String(input.idempotencyKey ?? "").slice(0, 80);
  if (!/^[\w:-]{8,80}$/u.test(key)) throw new BirdError(400, "IDEMPOTENCY_KEY", "مفتاح الطلب غير صالح.");
  const result = await db.transaction(async (tx: Tx) => {
    // The per-user lock comes first, so two requests with the same key cannot both miss the replay.
    await userLock(tx, input.userId);
    const [replay] = await tx.select().from(birdAttempts).where(and(eq(birdAttempts.userId, input.userId), eq(birdAttempts.idempotencyKey, key)));
    if (replay) return { replay: replay as typeof birdAttempts.$inferSelect };
    // Lock order: campaign, then round — the same order a pause uses — so the two never deadlock.
    const [peek] = await tx.select({ userId: birdExposures.userId, birdCampaignId: birdExposures.birdCampaignId }).from(birdExposures).where(eq(birdExposures.id, input.exposureId));
    if (!peek || peek.userId !== input.userId) throw new BirdError(404, "NOT_FOUND", "انتهى ظهور الطائر.");
    const [campaign] = (await tx.select().from(birdCampaigns).where(eq(birdCampaigns.id, peek.birdCampaignId)).for("update")) as CampaignRow[];
    const exposure = await lockedOpenExposure(tx, input.userId, input.exposureId, now);
    if (exposure.endedAt) throw new BirdError(409, "EXPOSURE_ENDED", exposure.endReason === "EXPIRED" ? "انتهى وقت الطائر." : "انتهى ظهور الطائر.");
    // A refusal that ends the round returns instead of throwing, so the end is committed; it is
    // thrown after the transaction.
    // EXHAUSTED still takes answers already on screen: a correct one is told the rewards ran out.
    if (!campaign || !(campaign.status === "ACTIVE" || campaign.status === "EXHAUSTED") || !campaign.endsAt || campaign.endsAt <= now) {
      await endExposure(tx, exposure.id, now, "CAMPAIGN_ENDED");
      return { refuse: new BirdError(409, "CAMPAIGN_ENDED", "انتهت هذه الحملة.") };
    }
    if (campaign.rulesVersion !== exposure.rulesVersion) {
      await endExposure(tx, exposure.id, now, "CAMPAIGN_ENDED");
      return { refuse: new BirdError(409, "RULES_CHANGED", "غيّر المعلن سؤال الحملة؛ سيظهر السؤال الجديد في ظهور لاحق.") };
    }
    // The serving rules hold for an answer too: a listing unpublished or stopped by review since the
    // round opened awards nothing, and the round ends as the merchant's, so no cooldown starts.
    const [listing] = await tx.select({ status: offers.status }).from(offers).where(eq(offers.id, campaign.listingId));
    if (listing?.status !== "PUBLISHED" || (await listingsStoppedByReview([campaign.listingId])).has(campaign.listingId)) {
      await endExposure(tx, exposure.id, now, "CAMPAIGN_ENDED");
      return { refuse: new BirdError(409, "LISTING_UNAVAILABLE", "توقف عرض هذا الإعلان، فلا تُصرف جائزة من هذه الجولة.") };
    }
    await tx
      .insert(birdParticipations)
      .values({ birdCampaignId: campaign.id, userId: input.userId })
      .onConflictDoNothing();
    const [participation] = await tx
      .select()
      .from(birdParticipations)
      .where(and(eq(birdParticipations.birdCampaignId, campaign.id), eq(birdParticipations.userId, input.userId)))
      .for("update");
    if (participation.status !== "PLAYING") {
      await endExposure(tx, exposure.id, now, "NO_ATTEMPTS");
      return { refuse: new BirdError(409, "ALREADY_PLAYED", participation.status === "WON" ? "فزت بهذه الحملة من قبل." : "استنفدت محاولاتك في هذه الحملة.") };
    }
    const stages = ((campaign.rules ?? {}) as BirdRules).stages ?? [];
    const stage = stages.length ? Math.max(0, Math.min(participation.stage, stages.length - 1)) : 0;
    const answer = String(input.answer ?? "").slice(0, 200);
    const correct = stages.length === 0 ? true : (stages[stage]?.answers ?? []).includes(normalizeBirdAnswer(answer));
    const finalStage = stages.length === 0 || stage >= stages.length - 1;
    const attemptBase = {
      id: randomUUID(),
      birdCampaignId: campaign.id,
      userId: input.userId,
      exposureId: exposure.id,
      stage,
      answerText: answer,
      correct,
      rulesVersion: campaign.rulesVersion,
      idempotencyKey: key,
    };
    if (!correct) {
      const used = participation.attemptsUsed + 1;
      await tx
        .update(birdParticipations)
        .set({ attemptsUsed: used, status: used >= campaign.maxAttempts ? "OUT_OF_ATTEMPTS" : "PLAYING", updatedAt: now })
        .where(and(eq(birdParticipations.birdCampaignId, campaign.id), eq(birdParticipations.userId, input.userId)));
      await tx.insert(birdAttempts).values({ ...attemptBase, outcome: "WRONG" });
      await endExposure(tx, exposure.id, now, "WRONG_ANSWER");
      await recordEvent(tx, { type: "ANSWER_WRONG", birdCampaignId: campaign.id, viewerId: input.userId, dedupKey: attemptBase.id });
      return { outcome: "WRONG" as const, exposure, attemptsLeft: Math.max(0, campaign.maxAttempts - used) };
    }
    await recordEvent(tx, { type: "ANSWER_CORRECT", birdCampaignId: campaign.id, viewerId: input.userId, dedupKey: attemptBase.id });
    if (!finalStage) {
      await tx
        .update(birdParticipations)
        .set({ stage: stage + 1, updatedAt: now })
        .where(and(eq(birdParticipations.birdCampaignId, campaign.id), eq(birdParticipations.userId, input.userId)));
      if (campaign.mechanic === "MULTI_STAGE") {
        await tx.insert(birdAttempts).values({ ...attemptBase, outcome: "STAGE_COMPLETE" });
        await endExposure(tx, exposure.id, now, "STAGE_COMPLETE");
        await recordEvent(tx, { type: "STAGE_COMPLETE", birdCampaignId: campaign.id, viewerId: input.userId, dedupKey: attemptBase.id });
        return { outcome: "STAGE_COMPLETE" as const, exposure, stage: stage + 1, total: stages.length };
      }
      await tx.insert(birdAttempts).values({ ...attemptBase, outcome: "NEXT_QUESTION" });
      const view = await viewOf(tx, exposure, campaign, { attemptsUsed: participation.attemptsUsed, stage: stage + 1 }, now);
      return { outcome: "NEXT_QUESTION" as const, exposure, view };
    }
    // Final stage, correct: allocate under the campaign row lock. The counter and the reward row are
    // written in this transaction; the response is built only after it commits.
    if (!campaign.unlimited && campaign.issuedCount >= (campaign.inventoryTotal ?? 0)) {
      await tx
        .update(birdParticipations)
        .set({ status: "SOLD_OUT", updatedAt: now })
        .where(and(eq(birdParticipations.birdCampaignId, campaign.id), eq(birdParticipations.userId, input.userId)));
      await tx.insert(birdAttempts).values({ ...attemptBase, outcome: "SOLD_OUT" });
      await endExposure(tx, exposure.id, now, "SOLD_OUT");
      await recordEvent(tx, { type: "SOLD_OUT", birdCampaignId: campaign.id, viewerId: input.userId, dedupKey: attemptBase.id });
      return { outcome: "SOLD_OUT" as const, exposure };
    }
    const rewardId = randomUUID();
    const issued = campaign.issuedCount + 1;
    const specialPrice = campaign.rewardKind === "COUPON" && Boolean(campaign.rewardValueMinor);
    const rewardExpiresAt = new Date(Math.max(now.getTime(), campaign.endsAt.getTime()) + BIRD_REWARD_VALID_DAYS * 86_400_000);
    await tx
      .update(birdCampaigns)
      .set({ issuedCount: issued, ...(!campaign.unlimited && issued >= (campaign.inventoryTotal ?? 0) ? { status: "EXHAUSTED" } : {}), updatedAt: now })
      .where(eq(birdCampaigns.id, campaign.id));
    await tx.insert(birdRewards).values({
      id: rewardId,
      birdCampaignId: campaign.id,
      userId: input.userId,
      sellerId: campaign.sellerId,
      kind: campaign.rewardKind!,
      label: campaign.rewardLabel!,
      valueMinor: campaign.rewardKind === "CASH" || specialPrice ? campaign.rewardValueMinor : null,
      currency: campaign.rewardKind === "CASH" || specialPrice ? campaign.rewardCurrency : null,
      status: "ISSUED",
      tokenHash: tokenHash(rewardToken(rewardId)),
      codeHash: codeHash(rewardCode(rewardId)),
      issuedAt: now,
      expiresAt: rewardExpiresAt,
    });
    // A special price becomes an agreed price for this winner alone: one order of one item uses it
    // once (lib/negotiations.ts consumeNegotiation), and the order card shows that price.
    if (specialPrice) {
      const [listing] = await tx.select({ unitPriceMinor: offers.unitPriceMinor, sellerId: offers.sellerId }).from(offers).where(eq(offers.id, campaign.listingId));
      const [marketRow] = await tx.select({ currencyCode: markets.currencyCode, minorUnitScale: markets.minorUnitScale }).from(markets).where(eq(markets.id, campaign.marketId));
      if (listing && marketRow && listing.sellerId !== input.userId && (listing.unitPriceMinor == null || campaign.rewardValueMinor! < listing.unitPriceMinor))
        await tx.insert(negotiations).values({
          id: randomUUID(), listingId: campaign.listingId, marketId: campaign.marketId, sellerId: listing.sellerId, buyerId: input.userId, status: "ACCEPTED",
          currencyCode: marketRow.currencyCode, minorUnitScale: marketRow.minorUnitScale, listedPriceMinor: listing.unitPriceMinor, agreedAmountMinor: campaign.rewardValueMinor,
          quantity: 1, lastActor: "SELLER", expiresAt: rewardExpiresAt,
        });
    }
    await tx
      .update(birdParticipations)
      .set({ status: "WON", stage: stages.length, updatedAt: now })
      .where(and(eq(birdParticipations.birdCampaignId, campaign.id), eq(birdParticipations.userId, input.userId)));
    await tx.insert(birdAttempts).values({ ...attemptBase, outcome: "WON", rewardId });
    await endExposure(tx, exposure.id, now, "WON");
    await recordEvent(tx, { type: "WIN", birdCampaignId: campaign.id, viewerId: input.userId, dedupKey: rewardId });
    return { outcome: "WON" as const, exposure, rewardId, rewardLabel: rewardLine(campaign), specialPrice };
  });
  // Committed. Only now is the outcome told to the user.
  if ("refuse" in result && result.refuse) throw result.refuse;
  const cooldown = async (exposureMode?: string) => (exposureMode === "AUTO" ? ((await cooldownUntil(db, input.userId))?.toISOString() ?? null) : null);
  if ("replay" in result && result.replay) {
    const attempt = result.replay;
    const [exposure] = await db.select().from(birdExposures).where(eq(birdExposures.id, attempt.exposureId));
    if (attempt.outcome === "WON") return { outcome: "WON", message: "مبروك! فزت بالجائزة. افتح بطاقة الجائزة لتستلمها من المتجر.", rewardId: attempt.rewardId!, cooldownUntil: await cooldown(exposure?.mode) };
    if (attempt.outcome === "WRONG") {
      const [campaign] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, attempt.birdCampaignId));
      const [participation] = await db.select().from(birdParticipations).where(and(eq(birdParticipations.birdCampaignId, attempt.birdCampaignId), eq(birdParticipations.userId, input.userId)));
      return { outcome: "WRONG", message: BIRD_WRONG_MESSAGE, attemptsLeft: Math.max(0, (campaign?.maxAttempts ?? 1) - (participation?.attemptsUsed ?? 0)), cooldownUntil: await cooldown(exposure?.mode) };
    }
    if (attempt.outcome === "SOLD_OUT") return { outcome: "SOLD_OUT", message: "إجابتك صحيحة، لكن جوائز هذه الحملة نفدت قبل إجابتك. لم تُصرف لك جائزة.", cooldownUntil: await cooldown(exposure?.mode) };
    if (attempt.outcome === "NEXT_QUESTION" && exposure) {
      // The round is still open on the next question: a retry gets that question again.
      const view = await exposureViewFor({ userId: input.userId, exposureId: exposure.id, now });
      if (view) return { outcome: "NEXT_QUESTION", message: "إجابة صحيحة! السؤال التالي:", bird: view };
    }
    return { outcome: "STAGE_COMPLETE", message: "إجابة صحيحة. تابع المرحلة التالية في ظهور قادم للطائر.", cooldownUntil: await cooldown(exposure?.mode) };
  }
  if (result.outcome === "WRONG") return { outcome: "WRONG", message: BIRD_WRONG_MESSAGE, attemptsLeft: result.attemptsLeft, cooldownUntil: await cooldown(result.exposure.mode) };
  if (result.outcome === "NEXT_QUESTION") return { outcome: "NEXT_QUESTION", message: "إجابة صحيحة! السؤال التالي:", bird: result.view };
  if (result.outcome === "STAGE_COMPLETE")
    return { outcome: "STAGE_COMPLETE", message: `أحسنت! أنهيت المرحلة ${result.stage} من ${result.total}. تابع المرحلة التالية في ظهور قادم للطائر.`, cooldownUntil: await cooldown(result.exposure.mode) };
  if (result.outcome === "SOLD_OUT") return { outcome: "SOLD_OUT", message: "إجابتك صحيحة، لكن جوائز هذه الحملة نفدت قبل إجابتك. لم تُصرف لك جائزة.", cooldownUntil: await cooldown(result.exposure.mode) };
  return { outcome: "WON", message: result.specialPrice ? `مبروك! فزت بـ ${result.rewardLabel}. اطلب المنتج الآن وسيظهر لك السعر الخاص في بطاقة الطلب.` : `مبروك! فزت بـ ${result.rewardLabel}. افتح بطاقة الجائزة لتستلمها من المتجر.`, rewardId: result.rewardId, cooldownUntil: await cooldown(result.exposure.mode) };
}

// ─── Reward Pass, verification, redemption ──────────────────────────────────

export type RewardPass = {
  id: string;
  kind: BirdRewardKind;
  kindLabel: string;
  label: string;
  valueLabel: string | null;
  status: string;
  statusLabel: string;
  advertiser: string;
  productTitle: string;
  issuedAt: string;
  expiresAt: string;
  /** Present only while the reward can still be redeemed. */
  qrPayload: string | null;
  code: string | null;
  cashState: string;
  redeemedAt: string | null;
  /**
   * Physical prizes: the winner may share a phone number with this advertiser only (opt-in).
   * `phone` is the winner's own shared number (shown only to them); `suggestedPhone` is their
   * account number, offered to prefill the box and never shared until they agree.
   */
  contact: { eligible: boolean; shared: boolean; phone: string | null; sharedAt: string | null; suggestedPhone: string | null; consentText: string } | null;
};

/** Version 2 (owner's rule, 2026-12-18): the box starts with the registered number and the winner may
 * change it, so the consent names the number written in the box rather than "my number". */
export const BIRD_CONTACT_CONSENT_VERSION = 2;
export function contactConsentText(advertiser: string) {
  return `أوافق على أن يصل الرقم المكتوب هنا إلى «${advertiser}» وحده، لترتيب استلام هذه الجائزة فقط. لا يراه أي متجر آخر ولا موظفو المتجر، ويُحذف بعد الاستلام أو عند انتهاء الجائزة أو متى ألغيت المشاركة.`;
}

const REWARD_STATUS_LABELS: Record<string, string> = {
  RESERVED: "محجوزة",
  ISSUED: "صالحة للاستلام",
  REDEEMED: "تم استلامها",
  EXPIRED: "منتهية",
  CANCELLED: "ملغاة",
};

async function settleRewardExpiry(tx: Tx, now: Date, where: any) {
  const expired = await tx
    .update(birdRewards)
    .set({ status: "EXPIRED" })
    .where(and(where, eq(birdRewards.status, "ISSUED"), lte(birdRewards.expiresAt, now)))
    .returning({ id: birdRewards.id });
  if (expired.length) await eraseContacts(tx, inArray(birdRewardContacts.rewardId, expired.map((row: { id: string }) => row.id)), "EXPIRED", now);
}

/**
 * Housekeeping: settles every reward past its expiry and erases any shared phone number whose
 * reward is no longer waiting to be collected, so a number never outlives its prize even when no
 * one opens the pass again. Run on a timer by the server.
 */
export async function sweepBirdRewardContacts(now = new Date()): Promise<{ expired: number; erased: number }> {
  return db.transaction(async (tx: Tx) => {
    const expired = await tx
      .update(birdRewards)
      .set({ status: "EXPIRED" })
      .where(and(eq(birdRewards.status, "ISSUED"), lte(birdRewards.expiresAt, now)))
      .returning({ id: birdRewards.id });
    const erased = await tx
      .update(birdRewardContacts)
      .set({ phone: null, erasedAt: now, eraseReason: sql`CASE WHEN r.status = 'REDEEMED' THEN 'REDEEMED' ELSE 'EXPIRED' END` })
      .from(sql`bird_rewards r`)
      .where(and(sql`r.id = ${birdRewardContacts.rewardId}`, sql`${birdRewardContacts.phone} IS NOT NULL`, sql`r.status <> 'ISSUED'`))
      .returning({ id: birdRewardContacts.rewardId });
    return { expired: expired.length, erased: erased.length };
  });
}

/** Erases shared phone numbers (the row keeps only when it was shared and why it went). */
async function eraseContacts(tx: Tx, where: any, reason: "WITHDRAWN" | "REDEEMED" | "EXPIRED" | "ACCOUNT_DELETED", now: Date) {
  await tx.update(birdRewardContacts).set({ phone: null, erasedAt: now, eraseReason: reason }).where(and(where, sql`${birdRewardContacts.phone} IS NOT NULL`));
}

async function passOf(reward: typeof birdRewards.$inferSelect): Promise<RewardPass> {
  const [campaign] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, reward.birdCampaignId));
  const facts = await subjectFacts(db, campaign as CampaignRow);
  const live = reward.status === "ISSUED";
  let contact: RewardPass["contact"] = null;
  if (reward.kind === "PHYSICAL") {
    const [row] = await db.select().from(birdRewardContacts).where(eq(birdRewardContacts.rewardId, reward.id));
    const [owner] = await db.select({ phoneCountryCode: users.phoneCountryCode, phoneNumber: users.phoneNumber }).from(users).where(eq(users.id, reward.userId));
    contact = {
      eligible: live,
      shared: Boolean(row?.phone),
      phone: row?.phone ?? null,
      sharedAt: row?.phone ? row.sharedAt.toISOString() : null,
      suggestedPhone: live && owner ? `${owner.phoneCountryCode}${owner.phoneNumber}` : null,
      consentText: contactConsentText(facts.advertiser),
    };
  }
  return {
    id: reward.id,
    kind: reward.kind as BirdRewardKind,
    kindLabel: REWARD_KIND_LABELS[reward.kind as BirdRewardKind],
    label: reward.label,
    valueLabel: reward.kind === "CASH" && reward.valueMinor ? cashLabel(reward.valueMinor, reward.currency) : null,
    status: reward.status,
    statusLabel: REWARD_STATUS_LABELS[reward.status] ?? reward.status,
    advertiser: facts.advertiser,
    productTitle: facts.productTitle,
    issuedAt: reward.issuedAt.toISOString(),
    expiresAt: reward.expiresAt.toISOString(),
    qrPayload: live ? `${BIRD_QR_PREFIX}${rewardToken(reward.id)}` : null,
    code: live ? rewardCode(reward.id) : null,
    cashState: reward.cashState,
    redeemedAt: reward.redeemedAt?.toISOString() ?? null,
    contact,
  };
}

export async function myBirdRewards(userId: string, now = new Date()): Promise<RewardPass[]> {
  await settleRewardExpiry(db, now, eq(birdRewards.userId, userId));
  const rows = await db.select().from(birdRewards).where(eq(birdRewards.userId, userId)).orderBy(desc(birdRewards.issuedAt)).limit(20);
  return Promise.all(rows.map((row) => passOf(row)));
}

/** The winner's own pass. QR and code appear only after a win and only to the winner. */
export async function birdRewardPass(userId: string, rewardId: string, now = new Date()): Promise<RewardPass> {
  await settleRewardExpiry(db, now, eq(birdRewards.id, rewardId));
  const [reward] = await db.select().from(birdRewards).where(eq(birdRewards.id, rewardId));
  if (!reward || reward.userId !== userId) throw new BirdError(404, "NOT_FOUND", "الجائزة غير موجودة.");
  await recordEvent(db, { type: "REWARD_VIEW", birdCampaignId: reward.birdCampaignId, viewerId: userId, dedupKey: `${reward.id}:${Math.floor(now.getTime() / 60_000)}` });
  return passOf(reward);
}

function hashesFor(input: { token?: string; code?: string }) {
  const raw = String(input.token ?? "").trim();
  const token = raw.startsWith(BIRD_QR_PREFIX) ? raw.slice(BIRD_QR_PREFIX.length) : raw;
  if (token && /^[A-Za-z0-9_-]{40,60}$/u.test(token)) return { column: birdRewards.tokenHash, hash: tokenHash(token) };
  const code = normalizeRewardCode(input.code ?? "");
  if (code.length === 10) return { column: birdRewards.codeHash, hash: codeHash(code) };
  return null;
}

async function verifyThrottle(merchantId: string, now: Date) {
  const [{ n }] = await db
    .select({ n: count() })
    .from(birdEvents)
    .where(and(eq(birdEvents.actorId, merchantId), eq(birdEvents.eventType, "VERIFY_FAIL"), gte(birdEvents.createdAt, new Date(now.getTime() - VERIFY_WINDOW_MS))));
  if (Number(n) >= VERIFY_FAILURE_LIMIT) throw new BirdError(429, "TOO_MANY_FAILURES", "محاولات تحقق خاطئة كثيرة. انتظر عشر دقائق ثم حاول مجددًا.");
}

export type RewardCheck = {
  rewardId: string;
  status: string;
  statusLabel: string;
  kind: BirdRewardKind;
  kindLabel: string;
  label: string;
  valueLabel: string | null;
  productTitle: string;
  issuedAt: string;
  expiresAt: string;
  redeemedAt: string | null;
  canRedeem: boolean;
  message: string;
};

function checkOf(reward: typeof birdRewards.$inferSelect, productTitle: string, now: Date): RewardCheck {
  const expired = reward.status === "ISSUED" && reward.expiresAt <= now;
  const status = expired ? "EXPIRED" : reward.status;
  return {
    rewardId: reward.id,
    status,
    statusLabel: REWARD_STATUS_LABELS[status] ?? status,
    kind: reward.kind as BirdRewardKind,
    kindLabel: REWARD_KIND_LABELS[reward.kind as BirdRewardKind],
    label: reward.label,
    valueLabel: reward.kind === "CASH" && reward.valueMinor ? cashLabel(reward.valueMinor, reward.currency) : null,
    productTitle,
    issuedAt: reward.issuedAt.toISOString(),
    expiresAt: reward.expiresAt.toISOString(),
    redeemedAt: reward.redeemedAt?.toISOString() ?? null,
    canRedeem: status === "ISSUED",
    message:
      status === "REDEEMED"
        ? BIRD_ALREADY_REDEEMED
        : status === "EXPIRED"
          ? "انتهت صلاحية هذه الجائزة ولا تُستلم."
          : status === "ISSUED"
            ? "الجائزة صالحة. سلّم الجائزة ثم أكّد الاسترداد."
            : "هذه الجائزة غير صالحة للاستلام.",
  };
}

/**
 * Who may check and redeem a reward: the campaign's own merchant, or an employee that merchant granted
 * «business.bird.redeem» in the campaign's market. Anyone else is treated as an unknown code.
 */
async function actsFor(tx: Tx, actorId: string, reward: typeof birdRewards.$inferSelect): Promise<"OWNER" | "STAFF" | null> {
  if (reward.sellerId === actorId) return "OWNER";
  const [campaign] = await tx.select({ marketId: birdCampaigns.marketId }).from(birdCampaigns).where(eq(birdCampaigns.id, reward.birdCampaignId));
  if (!campaign) return null;
  return (await staffMay(tx, { employeeId: actorId, sellerId: reward.sellerId, marketId: campaign.marketId, capability: "business.bird.redeem" })) ? "STAFF" : null;
}

/** An employee's check or redemption is recorded as theirs, on behalf of the owner. */
function staffNote(role: "OWNER" | "STAFF", sellerId: string): Record<string, unknown> | undefined {
  return role === "STAFF" ? { staff: true, onBehalfOf: sellerId } : undefined;
}

/**
 * The merchant's check of a scanned QR or a typed code. A reward of another merchant answers
 * exactly like an unknown code, so nothing about other campaigns leaks. Failures are throttled.
 */
export async function verifyBirdReward(input: { merchantId: string; token?: string; code?: string; now?: Date }): Promise<RewardCheck> {
  const now = input.now ?? new Date();
  await verifyThrottle(input.merchantId, now);
  const found = hashesFor(input);
  const [reward] = found ? await db.select().from(birdRewards).where(eq(found.column, found.hash)) : [];
  const role = reward ? await db.transaction((tx: Tx) => actsFor(tx, input.merchantId, reward)) : null;
  if (!reward || !role) {
    await recordEvent(db, { type: "VERIFY_FAIL", actorId: input.merchantId, dedupKey: randomUUID() });
    throw new BirdError(404, "UNKNOWN_REWARD", "الرمز غير صحيح أو لا يخص حملاتك.");
  }
  const [campaign] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, reward.birdCampaignId));
  const facts = await subjectFacts(db, campaign as CampaignRow);
  await recordEvent(db, { type: "VERIFY_OK", birdCampaignId: reward.birdCampaignId, actorId: input.merchantId, dedupKey: randomUUID(), metadata: staffNote(role, reward.sellerId) });
  return checkOf(reward, facts.productTitle, now);
}

/**
 * Redeems once, online only, by the campaign's own merchant. The row lock makes a double scan or a
 * second device see the redemption that won; the repeat gets the fixed «already redeemed» answer.
 */
export async function redeemBirdReward(input: { merchantId: string; token?: string; code?: string; now?: Date }): Promise<RewardCheck & { redeemed: boolean }> {
  const now = input.now ?? new Date();
  await verifyThrottle(input.merchantId, now);
  const found = hashesFor(input);
  const outcome = await db.transaction(async (tx: Tx) => {
    const [reward] = found ? await tx.select().from(birdRewards).where(eq(found.column, found.hash)).for("update") : [];
    const role = reward ? await actsFor(tx, input.merchantId, reward) : null;
    if (!reward || !role) return { kind: "UNKNOWN" as const };
    if (reward.status === "REDEEMED") {
      await recordEvent(tx, { type: "REDEEM_REPEAT", birdCampaignId: reward.birdCampaignId, actorId: input.merchantId, dedupKey: randomUUID(), metadata: staffNote(role, reward.sellerId) });
      return { kind: "DONE" as const, reward, redeemed: false };
    }
    if (reward.status !== "ISSUED" || reward.expiresAt <= now) {
      if (reward.status === "ISSUED") {
        await tx.update(birdRewards).set({ status: "EXPIRED" }).where(eq(birdRewards.id, reward.id));
        await eraseContacts(tx, eq(birdRewardContacts.rewardId, reward.id), "EXPIRED", now);
      }
      return { kind: "DONE" as const, reward: { ...reward, status: reward.status === "ISSUED" ? "EXPIRED" : reward.status }, redeemed: false };
    }
    await tx
      .update(birdRewards)
      .set({ status: "REDEEMED", redeemedAt: now, redeemedBy: input.merchantId, ...(reward.kind === "CASH" ? { cashState: "MERCHANT_MARKED_PAID" } : {}) })
      .where(and(eq(birdRewards.id, reward.id), eq(birdRewards.status, "ISSUED")));
    await eraseContacts(tx, eq(birdRewardContacts.rewardId, reward.id), "REDEEMED", now);
    await recordEvent(tx, { type: "REDEEM", birdCampaignId: reward.birdCampaignId, actorId: input.merchantId, dedupKey: reward.id, metadata: staffNote(role, reward.sellerId) });
    const [after] = await tx.select().from(birdRewards).where(eq(birdRewards.id, reward.id));
    return { kind: "DONE" as const, reward: after, redeemed: true };
  });
  if (outcome.kind === "UNKNOWN") {
    await recordEvent(db, { type: "VERIFY_FAIL", actorId: input.merchantId, dedupKey: randomUUID() });
    throw new BirdError(404, "UNKNOWN_REWARD", "الرمز غير صحيح أو لا يخص حملاتك.");
  }
  const [campaign] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, outcome.reward.birdCampaignId));
  const facts = await subjectFacts(db, campaign as CampaignRow);
  const check = checkOf(outcome.reward, facts.productTitle, now);
  return {
    ...check,
    redeemed: outcome.redeemed,
    message: outcome.redeemed
      ? outcome.reward.kind === "CASH"
        ? "تم الاسترداد: سجّلنا أن المتجر دفع الجائزة النقدية. يؤكد الفائز الاستلام من بطاقته."
        : "تم الاسترداد. لا يمكن استخدام هذه الجائزة مرة أخرى."
      : check.message,
  };
}

/** The winner confirms receiving a cash prize the merchant marked as paid. No money moves here. */
export async function confirmCashReceived(input: { userId: string; rewardId: string; now?: Date }) {
  const now = input.now ?? new Date();
  return db.transaction(async (tx: Tx) => {
    const [reward] = await tx.select().from(birdRewards).where(eq(birdRewards.id, input.rewardId)).for("update");
    if (!reward || reward.userId !== input.userId) throw new BirdError(404, "NOT_FOUND", "الجائزة غير موجودة.");
    if (reward.kind !== "CASH") throw new BirdError(409, "NOT_CASH", "هذه ليست جائزة نقدية.");
    if (reward.cashState === "USER_CONFIRMED" || reward.cashState === "PROVIDER_VERIFIED") return passOf(reward);
    if (reward.cashState !== "MERCHANT_MARKED_PAID") throw new BirdError(409, "NOT_PAID_YET", "لم يسجّل المتجر دفع الجائزة بعد.");
    await tx.update(birdRewards).set({ cashState: "USER_CONFIRMED", cashUserConfirmedAt: now }).where(eq(birdRewards.id, reward.id));
    await recordEvent(tx, { type: "CASH_USER_CONFIRMED", birdCampaignId: reward.birdCampaignId, viewerId: input.userId, dedupKey: reward.id });
    const [after] = await tx.select().from(birdRewards).where(eq(birdRewards.id, reward.id));
    return passOf(after);
  });
}

/** The user's cooldown state, read-only, for the client to schedule its next check. */
export async function birdCooldownFor(userId: string) {
  const until = await cooldownUntil(db, userId);
  return { cooldownUntil: until && until > new Date() ? until.toISOString() : null };
}

// ─── Physical prize: the winner's opt-in phone number for the advertiser ────

/** Digits only, with an optional leading +; Arabic-Indic digits accepted. 7 to 15 digits. */
export function normalizeContactPhone(raw: string): string | null {
  const text = normalizeDigits(String(raw ?? "")).replace(/[\s\-().]/gu, "");
  const match = /^(\+|00)?(\d{7,15})$/u.exec(text);
  if (!match) return null;
  return `${match[1] ? "+" : ""}${match[2]}`;
}

/**
 * The winner shares a number with this reward's advertiser. Requires their explicit agreement
 * (`consent: true`, the wording on the card) and a live physical prize. Sharing again replaces it.
 */
export async function shareRewardContact(input: { userId: string; rewardId: string; phone: string; consent: boolean; now?: Date }): Promise<RewardPass> {
  const now = input.now ?? new Date();
  if (input.consent !== true) throw new BirdError(400, "CONSENT_REQUIRED", "شارك رقمك فقط بعد الموافقة على وصوله إلى المعلن.");
  const phone = normalizeContactPhone(input.phone);
  if (!phone) throw new BirdError(400, "PHONE_INVALID", "اكتب رقم هاتف صحيحًا، مثل +96550000000.");
  await settleRewardExpiry(db, now, eq(birdRewards.id, input.rewardId));
  const reward = await db.transaction(async (tx: Tx) => {
    const [row] = await tx.select().from(birdRewards).where(eq(birdRewards.id, input.rewardId)).for("update");
    if (!row || row.userId !== input.userId) throw new BirdError(404, "NOT_FOUND", "الجائزة غير موجودة.");
    if (row.kind !== "PHYSICAL") throw new BirdError(409, "NOT_PHYSICAL", "مشاركة الرقم متاحة للجوائز المادية فقط.");
    if (row.status !== "ISSUED" || row.expiresAt <= now) throw new BirdError(409, "NOT_LIVE", "هذه الجائزة لم تعد قابلة للاستلام، فلا حاجة لمشاركة رقمك.");
    await tx
      .insert(birdRewardContacts)
      .values({ rewardId: row.id, birdCampaignId: row.birdCampaignId, sellerId: row.sellerId, userId: row.userId, phone, consentVersion: BIRD_CONTACT_CONSENT_VERSION, sharedAt: now })
      .onConflictDoUpdate({ target: birdRewardContacts.rewardId, set: { phone, consentVersion: BIRD_CONTACT_CONSENT_VERSION, sharedAt: now, erasedAt: null, eraseReason: null } });
    await recordEvent(tx, { type: "CONTACT_SHARED", birdCampaignId: row.birdCampaignId, viewerId: input.userId, dedupKey: randomUUID() });
    return row;
  });
  return passOf(reward);
}

/** The winner takes the number back. The advertiser no longer sees it. */
export async function withdrawRewardContact(input: { userId: string; rewardId: string; now?: Date }): Promise<RewardPass> {
  const now = input.now ?? new Date();
  const [reward] = await db.select().from(birdRewards).where(eq(birdRewards.id, input.rewardId));
  if (!reward || reward.userId !== input.userId) throw new BirdError(404, "NOT_FOUND", "الجائزة غير موجودة.");
  await db.transaction(async (tx: Tx) => {
    await eraseContacts(tx, eq(birdRewardContacts.rewardId, reward.id), "WITHDRAWN", now);
    await recordEvent(tx, { type: "CONTACT_WITHDRAWN", birdCampaignId: reward.birdCampaignId, viewerId: input.userId, dedupKey: randomUUID() });
  });
  return passOf(reward);
}

export type BirdWinnerContact = { rewardRef: string; rewardLabel: string; phone: string; sharedAt: string; expiresAt: string };

/**
 * The numbers winners shared for one campaign, read by its own merchant only. Staff and other
 * merchants get the same not-found as for an unknown campaign. Expired rewards are erased first.
 */
export async function birdCampaignContacts(input: { merchantId: string; birdCampaignId: string; now?: Date }): Promise<BirdWinnerContact[]> {
  const now = input.now ?? new Date();
  const [campaign] = await db.select({ id: birdCampaigns.id, sellerId: birdCampaigns.sellerId }).from(birdCampaigns).where(eq(birdCampaigns.id, input.birdCampaignId));
  if (!campaign || campaign.sellerId !== input.merchantId) throw new BirdError(404, "NOT_FOUND", "الحملة غير موجودة.");
  await settleRewardExpiry(db, now, eq(birdRewards.birdCampaignId, campaign.id));
  const rows = await db
    .select({ rewardId: birdRewardContacts.rewardId, phone: birdRewardContacts.phone, sharedAt: birdRewardContacts.sharedAt, label: birdRewards.label, expiresAt: birdRewards.expiresAt, status: birdRewards.status })
    .from(birdRewardContacts)
    .innerJoin(birdRewards, eq(birdRewards.id, birdRewardContacts.rewardId))
    .where(and(eq(birdRewardContacts.birdCampaignId, campaign.id), eq(birdRewardContacts.sellerId, input.merchantId), sql`${birdRewardContacts.phone} IS NOT NULL`, eq(birdRewards.status, "ISSUED")))
    .orderBy(desc(birdRewardContacts.sharedAt))
    .limit(200);
  return rows.map((row) => ({
    rewardRef: row.rewardId.slice(0, 8).toUpperCase(),
    rewardLabel: row.label,
    phone: row.phone ?? "",
    sharedAt: row.sharedAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  }));
}

// ─── Staff: the owner's employees redeem rewards and read aggregate statistics ─

export type BirdStaffCapability = "business.bird.redeem" | "business.bird.stats";

/**
 * Whether `employeeId` acts for `sellerId` in `marketId` with `capability`: an ACTIVE human grant from
 * that owner (business delegation), checked by the shared delegation resolver (live grant, active
 * staff membership, business not blocked). Never true for another merchant's campaigns.
 */
async function staffMay(tx: Tx, input: { employeeId: string; sellerId: string; marketId: string; capability: BirdStaffCapability }): Promise<boolean> {
  if (input.employeeId === input.sellerId) return false;
  const grants = await tx
    .select({ id: businessDelegations.id, capabilities: businessDelegations.capabilities })
    .from(businessDelegations)
    .where(
      and(
        eq(businessDelegations.employeeUserId, input.employeeId),
        eq(businessDelegations.grantorActorId, input.sellerId),
        eq(businessDelegations.marketId, input.marketId),
        eq(businessDelegations.employeeType, "HUMAN"),
        eq(businessDelegations.status, "ACTIVE"),
      ),
    );
  for (const grant of grants) {
    if (!(grant.capabilities as string[]).includes(input.capability)) continue;
    try {
      const authority = await resolveBusinessDelegationAuthorityTx(tx, {
        delegationId: grant.id,
        marketId: input.marketId,
        principal: { type: "HUMAN", userId: input.employeeId },
        requiredCapability: input.capability,
      });
      if (authority.allowed) return true;
    } catch {
      // A grant that no longer resolves (business gone) is simply no authority.
    }
  }
  return false;
}

export type BirdStaffCampaign = { id: string; productTitle: string; advertiser: string; statusLabel: string; stats: BirdStats };

/** The paid Bird campaigns whose owners let this employee read statistics (aggregate only). */
export async function birdStaffCampaigns(input: { employeeId: string; now?: Date }): Promise<BirdStaffCampaign[]> {
  const now = input.now ?? new Date();
  const grants = await db
    .select({ sellerId: businessDelegations.grantorActorId, marketId: businessDelegations.marketId, capabilities: businessDelegations.capabilities })
    .from(businessDelegations)
    .where(and(eq(businessDelegations.employeeUserId, input.employeeId), eq(businessDelegations.employeeType, "HUMAN"), eq(businessDelegations.status, "ACTIVE")));
  const owners = new Map<string, { sellerId: string; marketId: string }>();
  for (const grant of grants)
    if ((grant.capabilities as string[]).includes("business.bird.stats")) owners.set(`${grant.sellerId}:${grant.marketId}`, { sellerId: grant.sellerId, marketId: grant.marketId });
  const result: BirdStaffCampaign[] = [];
  for (const owner of owners.values()) {
    const allowed = await db.transaction((tx: Tx) => staffMay(tx, { employeeId: input.employeeId, ...owner, capability: "business.bird.stats" }));
    if (!allowed) continue;
    await db.transaction((tx: Tx) => settleEnded(tx, now, { sellerId: owner.sellerId }));
    const rows = await db
      .select()
      .from(birdCampaigns)
      .where(and(eq(birdCampaigns.sellerId, owner.sellerId), eq(birdCampaigns.marketId, owner.marketId), inArray(birdCampaigns.status, ["ACTIVE", "PAUSED", "EXHAUSTED", "ENDED"])))
      .orderBy(desc(birdCampaigns.createdAt))
      .limit(20);
    for (const row of rows as CampaignRow[]) {
      const facts = await subjectFacts(db, row);
      result.push({ id: row.id, productTitle: facts.productTitle, advertiser: facts.advertiser, statusLabel: STATUS_LABELS[row.status] ?? row.status, stats: await statsOf(row) });
    }
  }
  return result;
}

/** One campaign's aggregate statistics for an employee allowed to read them; otherwise not found. */
export async function birdStaffCampaignStats(input: { employeeId: string; birdCampaignId: string }): Promise<BirdStaffCampaign> {
  await settleEnded(db, new Date(), { id: input.birdCampaignId });
  const [row] = await db.select().from(birdCampaigns).where(eq(birdCampaigns.id, input.birdCampaignId));
  const campaign = row as CampaignRow | undefined;
  const allowed =
    campaign && campaign.status !== "DRAFT" && campaign.status !== "CANCELLED"
      ? await db.transaction((tx: Tx) => staffMay(tx, { employeeId: input.employeeId, sellerId: campaign.sellerId, marketId: campaign.marketId, capability: "business.bird.stats" }))
      : false;
  if (!campaign || !allowed) throw new BirdError(404, "NOT_FOUND", "الحملة غير موجودة.");
  const facts = await subjectFacts(db, campaign);
  return { id: campaign.id, productTitle: facts.productTitle, advertiser: facts.advertiser, statusLabel: STATUS_LABELS[campaign.status] ?? campaign.status, stats: await statsOf(campaign) };
}

// ─── Owner: granting and removing a Bird employee through the business delegation system ──

const BIRD_STAFF_DAYS = 89;

/** A delegation refusal (4xx with an Arabic message) reaches the owner as a Bird answer. */
async function delegationStep<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (typeof status === "number" && status >= 400 && status < 500)
      throw new BirdError(status, String((error as { code?: string }).code ?? "DELEGATION_REFUSED"), (error as Error).message);
    throw error;
  }
}

function maskedPhone(normalized: string) {
  return `•••• ${normalized.slice(-4)}`;
}

async function staffTarget(input: { ownerId: string; market: { id: string; countryCode: string }; phone: string }) {
  const parsed = parsePhoneNumberFromString(normalizeDigits(input.phone).replace(/[\s()-]/g, "").replace(/^00/, "+"), input.market.countryCode as never);
  if (!parsed || !parsed.isValid()) throw new BirdError(400, "PHONE_INVALID", "اكتب رقم جوال الموظف كاملًا، مثل 0791234567.");
  const [business] = await db
    .select()
    .from(businessOperatingProfiles)
    .where(and(eq(businessOperatingProfiles.ownerUserId, input.ownerId), eq(businessOperatingProfiles.marketId, input.market.id), inArray(businessOperatingProfiles.status, ["DRAFT", "ACTIVE"])))
    .orderBy(asc(businessOperatingProfiles.createdAt))
    .limit(1);
  if (!business) throw new BirdError(409, "NO_BUSINESS", "يحتاج إضافة موظف إلى نشاط تجاري مسجل باسمك في جاسم. قل «عندي متجر اسمه …» لتسجيله، ثم أضف الموظف.");
  const [employee] = await db
    .select({ id: users.id, status: users.status, phoneVerified: users.phoneVerified, displayName: users.displayName })
    .from(users)
    .where(eq(users.normalizedPhone, parsed.number));
  return { business, account: employee ?? null, label: maskedPhone(parsed.number) };
}

const STAFF_LOOKUP_LIMIT = 10;
const STAFF_LOOKUP_WINDOW_MS = 60 * 60_000;

/** At most ten employee look-ups an hour per owner, so the grant cannot be used to probe numbers. */
async function staffLookupThrottle(ownerId: string, now: Date) {
  const [{ n }] = await db
    .select({ n: count() })
    .from(birdEvents)
    .where(and(eq(birdEvents.actorId, ownerId), eq(birdEvents.eventType, "STAFF_LOOKUP"), gte(birdEvents.createdAt, new Date(now.getTime() - STAFF_LOOKUP_WINDOW_MS))));
  if (Number(n) >= STAFF_LOOKUP_LIMIT) throw new BirdError(429, "TOO_MANY_LOOKUPS", "أضفت أو أزلت موظفين كثيرًا خلال ساعة. حاول مجددًا بعد قليل.");
  await db.transaction((tx: Tx) => recordEvent(tx, { type: "STAFF_LOOKUP", actorId: ownerId, dedupKey: randomUUID() }));
}

/** Every Bird grant this owner made to this account, under any of the owner's businesses. */
async function birdGrantsTo(ownerId: string, employeeId: string, statuses: Array<"DRAFT" | "ACTIVE" | "SUSPENDED">, now: Date) {
  const rows = await db
    .select()
    .from(businessDelegations)
    .where(and(eq(businessDelegations.grantorActorId, ownerId), eq(businessDelegations.employeeUserId, employeeId), inArray(businessDelegations.status, statuses)));
  return rows.filter(
    (row: typeof businessDelegations.$inferSelect) =>
      (row.status !== "ACTIVE" || row.expiresAt > now) && (row.capabilities as string[]).some((c) => (BIRD_STAFF_CAPABILITIES as readonly string[]).includes(c)),
  );
}

/**
 * The owner makes an account a Bird employee: redeem rewards and read aggregate statistics, nothing
 * else (no edits, funding, pausing or winners' numbers). An ordinary business delegation, active
 * for 89 days, which the owner can revoke at any time.
 */
export async function grantBirdStaff(input: { ownerId: string; market: { id: string; countryCode: string }; phone: string; now?: Date }) {
  const now = input.now ?? new Date();
  const target = await staffTarget(input);
  await staffLookupThrottle(input.ownerId, now);
  // Only an active account whose phone number was verified can be made an employee: an unverified
  // number proves nothing about who holds the account.
  const account = target.account;
  if (!account || account.status !== "ACTIVE" || !account.phoneVerified)
    throw new BirdError(404, "EMPLOYEE_NOT_FOUND", `لا يوجد حساب جاسم نشط برقم موثّق ${target.label}. اطلب من الموظف التسجيل بهذا الرقم وتوثيقه أولًا.`);
  if (account.id === input.ownerId) throw new BirdError(400, "SELF", "هذا رقمك أنت؛ اكتب رقم الموظف.");
  const grants = await birdGrantsTo(input.ownerId, account.id, ["ACTIVE", "DRAFT"], now);
  const full = (row: typeof businessDelegations.$inferSelect) => BIRD_STAFF_CAPABILITIES.every((c) => (row.capabilities as string[]).includes(c));
  const existing = grants.find((row: typeof businessDelegations.$inferSelect) => row.status === "ACTIVE" && full(row));
  if (existing) return { created: false, employee: target.label, name: account.displayName, expiresAt: existing.expiresAt.toISOString() };
  const scope = { actorId: input.ownerId, marketId: input.market.id, businessId: target.business.id };
  // A grant left in DRAFT by an earlier failed activation is activated, not duplicated.
  const draft = grants.find((row: typeof businessDelegations.$inferSelect) => row.status === "DRAFT" && row.businessId === target.business.id && row.expiresAt > now && full(row));
  if (draft) {
    await delegationStep(() => activateBusinessDelegation({ ...scope, delegationId: draft.id, body: { confirm: true, expectedVersion: draft.version } }));
    return { created: true, employee: target.label, name: account.displayName, expiresAt: draft.expiresAt.toISOString() };
  }
  const employee = account;
  const expiresAt = new Date(now.getTime() + BIRD_STAFF_DAYS * 24 * 60 * 60_000);
  const created = await delegationStep(() => createBusinessDelegation({
    ...scope,
    body: {
      employee: { type: "HUMAN", userId: employee.id },
      capabilities: [...BIRD_STAFF_CAPABILITIES],
      resourceScope: { kind: "BUSINESS" },
      expiresAt: expiresAt.toISOString(),
      // A fresh key per grant: a re-grant after a removal is a new request, not a replay.
      idempotencyKey: `bird-staff-${randomUUID()}`,
    },
  }));
  if (created.delegation.status === "DRAFT")
    await delegationStep(() => activateBusinessDelegation({ ...scope, delegationId: created.delegation.id, body: { confirm: true, expectedVersion: created.delegation.version } }));
  return { created: true, employee: target.label, name: account.displayName, expiresAt: expiresAt.toISOString() };
}

/**
 * The owner removes an employee's Bird access: every Bird grant this owner made to that account,
 * under any of the owner's businesses, whatever the account's status.
 */
export async function revokeBirdStaff(input: { ownerId: string; market: { id: string; countryCode: string }; phone: string; now?: Date }) {
  const now = input.now ?? new Date();
  const target = await staffTarget(input);
  await staffLookupThrottle(input.ownerId, now);
  const grants = target.account ? await birdGrantsTo(input.ownerId, target.account.id, ["ACTIVE", "DRAFT", "SUSPENDED"], new Date(0)) : [];
  for (const grant of grants)
    await delegationStep(() =>
      revokeBusinessDelegation({ actorId: input.ownerId, marketId: grant.marketId, businessId: grant.businessId, delegationId: grant.id, body: { confirm: true, expectedVersion: grant.version } }),
    );
  return { revoked: grants.length, employee: target.label };
}

/**
 * Account deletion, inside the deletion transaction. As a player: every phone number they shared
 * is erased, their typed answers are emptied and their open rounds end. As an advertiser: their
 * live campaigns end (drafts are cancelled), the rounds open on them end and every number winners
 * shared with them is erased. Prize and campaign rows stay so stock and counts stay consistent.
 */
export async function eraseBirdDataForDeletedAccount(tx: Tx, userId: string, now = new Date()): Promise<void> {
  await eraseContacts(tx, or(eq(birdRewardContacts.userId, userId), eq(birdRewardContacts.sellerId, userId)), "ACCOUNT_DELETED", now);
  await tx.update(birdAttempts).set({ answerText: "" }).where(and(eq(birdAttempts.userId, userId), ne(birdAttempts.answerText, "")));
  await tx
    .update(birdExposures)
    .set({ endedAt: now, endReason: "ACCOUNT_DELETED" })
    .where(and(eq(birdExposures.userId, userId), isNull(birdExposures.endedAt)));
  const live = await tx
    .update(birdCampaigns)
    .set({ status: "ENDED", updatedAt: now })
    .where(and(eq(birdCampaigns.sellerId, userId), inArray(birdCampaigns.status, ["ACTIVE", "PAUSED", "EXHAUSTED"])))
    .returning({ id: birdCampaigns.id });
  await tx
    .update(birdCampaigns)
    .set({ status: "CANCELLED", updatedAt: now })
    .where(and(eq(birdCampaigns.sellerId, userId), eq(birdCampaigns.status, "DRAFT")));
  if (live.length)
    await tx
      .update(birdExposures)
      .set({ endedAt: now, endReason: "CAMPAIGN_ENDED" })
      .where(and(inArray(birdExposures.birdCampaignId, live.map((row: { id: string }) => row.id)), isNull(birdExposures.endedAt)));
}

/**
 * The user's own Jassim Bird records for the personal-data export. Prize tokens and pickup codes
 * are left out (not even hashed), and an advertiser's export never holds a winner's number:
 * that number is the winner's data and appears only in the winner's own export.
 */
export async function birdPersonalDataExport(userId: string, limit: number) {
  const take = limit + 1;
  const bounded = <T>(rows: T[]) => ({ items: rows.slice(0, limit), truncated: rows.length > limit });
  const iso = (value: Date | null | undefined) => value?.toISOString() ?? null;
  const [participations, attempts, rounds, rewards, contacts, campaigns] = await Promise.all([
    db.select().from(birdParticipations).where(eq(birdParticipations.userId, userId)).orderBy(desc(birdParticipations.createdAt)).limit(take),
    db
      .select({ birdCampaignId: birdAttempts.birdCampaignId, stage: birdAttempts.stage, answerText: birdAttempts.answerText, correct: birdAttempts.correct, outcome: birdAttempts.outcome, createdAt: birdAttempts.createdAt })
      .from(birdAttempts)
      .where(eq(birdAttempts.userId, userId))
      .orderBy(desc(birdAttempts.createdAt))
      .limit(take),
    db
      .select({ birdCampaignId: birdExposures.birdCampaignId, mode: birdExposures.mode, shownAt: birdExposures.shownAt, endedAt: birdExposures.endedAt, endReason: birdExposures.endReason })
      .from(birdExposures)
      .where(eq(birdExposures.userId, userId))
      .orderBy(desc(birdExposures.shownAt))
      .limit(take),
    db
      .select({ id: birdRewards.id, birdCampaignId: birdRewards.birdCampaignId, kind: birdRewards.kind, label: birdRewards.label, valueMinor: birdRewards.valueMinor, currency: birdRewards.currency, status: birdRewards.status, issuedAt: birdRewards.issuedAt, expiresAt: birdRewards.expiresAt, redeemedAt: birdRewards.redeemedAt })
      .from(birdRewards)
      .where(eq(birdRewards.userId, userId))
      .orderBy(desc(birdRewards.issuedAt))
      .limit(take),
    db
      .select({ rewardId: birdRewardContacts.rewardId, phone: birdRewardContacts.phone, sharedAt: birdRewardContacts.sharedAt, erasedAt: birdRewardContacts.erasedAt, eraseReason: birdRewardContacts.eraseReason })
      .from(birdRewardContacts)
      .where(eq(birdRewardContacts.userId, userId))
      .orderBy(desc(birdRewardContacts.sharedAt))
      .limit(take),
    db
      .select({ id: birdCampaigns.id, status: birdCampaigns.status, mechanic: birdCampaigns.mechanic, rewardKind: birdCampaigns.rewardKind, rewardLabel: birdCampaigns.rewardLabel, inventoryTotal: birdCampaigns.inventoryTotal, unlimited: birdCampaigns.unlimited, issuedCount: birdCampaigns.issuedCount, startsAt: birdCampaigns.startsAt, endsAt: birdCampaigns.endsAt, createdAt: birdCampaigns.createdAt })
      .from(birdCampaigns)
      .where(eq(birdCampaigns.sellerId, userId))
      .orderBy(desc(birdCampaigns.createdAt))
      .limit(take),
  ]);
  return {
    participations: bounded(participations.map((row: any) => ({ birdCampaignId: row.birdCampaignId, status: row.status, attemptsUsed: row.attemptsUsed, stage: row.stage, createdAt: iso(row.createdAt) }))),
    attempts: bounded(attempts.map((row: any) => ({ ...row, createdAt: iso(row.createdAt) }))),
    rounds: bounded(rounds.map((row: any) => ({ ...row, shownAt: iso(row.shownAt), endedAt: iso(row.endedAt) }))),
    rewards: bounded(rewards.map((row: any) => ({ ...row, issuedAt: iso(row.issuedAt), expiresAt: iso(row.expiresAt), redeemedAt: iso(row.redeemedAt) }))),
    sharedContacts: bounded(contacts.map((row: any) => ({ ...row, sharedAt: iso(row.sharedAt), erasedAt: iso(row.erasedAt) }))),
    campaigns: bounded(campaigns.map((row: any) => ({ ...row, startsAt: iso(row.startsAt), endsAt: iso(row.endsAt), createdAt: iso(row.createdAt) }))),
  };
}

/** How many Bird campaigns the user has played, for the privacy summary. */
export async function birdParticipationCount(userId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(birdParticipations).where(eq(birdParticipations.userId, userId));
  return Number(row?.n ?? 0);
}
