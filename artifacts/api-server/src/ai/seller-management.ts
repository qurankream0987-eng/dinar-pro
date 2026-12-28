import { pendingActionLapsed } from "./action-foundation";
import { contactSharingLabel, contactSharingOf } from "../lib/listing-contact-consent";
import { activeTemporaryOffer, temporaryOfferProblem } from "../lib/offer-metadata";
import { and, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  aiResultSets,
  aiUiBlocks,
  conversations,
  db,
  marketplaceInquiries,
  negotiations,
  offers,
  orderItems,
  orders,
  saleReports,
} from "@workspace/db";
import { commerceMode } from "../lib/commerce-mode";
import { listingViewCounts } from "../lib/listing-views";
import { comparablePrices } from "../lib/recommendations";
import { campaignAnalytics, servingCampaignsFor } from "../lib/promotions";
import type { ClaimKind, SellerListingFacts } from "./model-turn";
import { SellerBusinessInsight } from "@workspace/api-zod/conversation-runtime";
import { buildDraftReview, ConversationDraft } from "./listing-draft";
import { listMarketplaceCategories } from "../lib/marketplace-categories";
import { UpdateListingBody } from "@workspace/api-zod";
import {
  sellerEmployeeDraftBinding,
  sellerEmployeeDraftBindingMatches,
} from "../lib/business-delegations";
import {
  type ListingPricingMode,
  type MarketplaceCategorySchema,
} from "@workspace/api-zod/marketplace-schemas";
import type { marketFor } from "../lib/markets";
import { searchMarketplaceListings } from "../lib/marketplace-listings";
import {
  archiveOwnedListing,
  buildListingUpdateBody,
  changeOwnedListingStatus,
  parseListingPriceMinor,
  updateOwnedListing,
} from "../lib/listing-management";
import { listingSource, sourceControlledMessage } from "../lib/provider-source";
import { normalizeListingContactPhone } from "../lib/listing-contact";
import {
  categorySchema as schemaFromRow,
  resolveMarketplaceCategory,
} from "../lib/marketplace-categories";
import { normalizeSearch, resultPosition } from "./search-context";
import { MAX_LISTING_PHOTOS } from "../lib/listing-photos";
import { extractListingReference, extractNamedReference, matchListingReference, type ListingReference } from "./listing-reference";
import { looksLikeListingEdit, planListingEdit, type ListingEditExtractor } from "./listing-edit-extraction";
import { expandAmountMultipliers, explicitListingOrdinal } from "./arabic-normalization";
import { PUBLICATION_GAP_TEXT, type PublicationGap } from "../lib/publication-requirements";
import { parseCommandNumbers } from "./action-foundation";
import type { ToolResult } from "./tool-registry";
import { isAiUsageQuestion } from "./usage-intent";
import { SALES_QUESTION, salesPrompt, sellerSalesInsight } from "./seller-sales";

type Market = Awaited<ReturnType<typeof marketFor>>;
type SurfaceTurn = { tool: string; version: 1; result: ToolResult };

const PreviewQuery = z
  .object({
    kind: z.literal("LISTING_PREVIEW"),
    ownerId: z.string().min(1),
    listingId: z.string().min(1),
    operation: z.enum(["UPDATE", "PAUSE", "RESUME", "ARCHIVE"]),
    status: z.enum(["PENDING", "CONFIRMED", "CANCELLED", "EXPIRED"]),
    expectedUpdatedAt: z.string().datetime(),
    updateBody: z.record(z.string(), z.unknown()).optional(),
    fieldLabel: z.string().min(1).max(40),
    beforeValue: z.string().max(500),
    afterValue: z.string().max(500),
    listingTitle: z.string().min(1).max(250),
    /** The seller's words, so a stale confirmation can be re-reviewed with current values. */
    request: z.string().max(2000).optional(),
    reason: z.enum(["SOLD"]).optional(),
    /** What a temporary offer was asked with, so its length or price can be changed on the open review. */
    offer: z.object({ price: z.string().max(20).optional(), percent: z.number().positive().max(99).optional(), durationMs: z.number().int().positive() }).strict().optional(),
  })
  .strict();

const SellerContextQuery = z
  .object({
    kind: z.literal("SELLER_CONTEXT"),
    ownerId: z.string().min(1),
  })
  .strict();

export type ListingManagementPreview = {
  previewId: string;
  action: "UPDATE" | "PAUSE" | "RESUME" | "ARCHIVE";
  listingId: string;
  listingTitle: string;
  fieldLabel: string;
  beforeValue: string;
  afterValue: string;
  status: "PENDING" | "CONFIRMED" | "CANCELLED" | "EXPIRED";
  offer?: { durationMs: number; note?: string };
};

export function parseListingManagementPreview(
  value: unknown,
): ListingManagementPreview | null {
  const parsed = z
    .object({
      previewId: z.string().uuid(),
      action: z.enum(["UPDATE", "PAUSE", "RESUME", "ARCHIVE"]),
      listingId: z.string().min(1),
      listingTitle: z.string().min(1),
      fieldLabel: z.string().min(1),
      beforeValue: z.string(),
      afterValue: z.string(),
      status: z.enum(["PENDING", "CONFIRMED", "CANCELLED", "EXPIRED"]),
    })
    .strict()
    .safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseStoredListingManagementPreviewStatus(value: unknown) {
  const parsed = PreviewQuery.safeParse(value);
  return parsed.success ? parsed.data.status : null;
}

function normalizeDigits(value: string) {
  return value
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)));
}

function formatMinor(minor: number, scale: number) {
  const digits = String(minor).padStart(scale + 1, "0");
  if (scale === 0) return digits;
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

function matchTokens(value: string) {
  return normalizeSearch(value)
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => token.replace(/^ال/, ""));
}

const UPDATE_VERBS = "(?:غير|عدل|حدث|غيّر|عدّل|حدّث|خلي|خل|اجعل|زود|زيد|زد|نزل|قلل|ارفع|خفض)";
const ORDINAL_WORD =
  "(?:(?:ال)?(?:اول(?:ى|ي)?|ثاني(?:ة|ه)?|ثالث(?:ة|ه)?|رابع(?:ة|ه)?|خامس(?:ة|ه)?|سادس(?:ة|ه)?|سابع(?:ة|ه)?|ثامن(?:ة|ه)?|تاسع(?:ة|ه)?|عاشر(?:ة|ه)?|اخير(?:ة|ه)?))";
/** Optional listing reference between a field and its value: "الإعلان الثاني", "هذه القطعة", "القطعة التي عرضتها". */
const LISTING_TARGET =
  `(?:\\s+(?:هذه|هذا|هذي)?\\s*(?:الاعلان|العرض|المنتج|القطعة|القطعه)(?:\\s+(?:التي|اللي|الي)\\s+\\S+)?)?(?:\\s+(?:هذه|هذا|هذي))?(?:\\s*${ORDINAL_WORD}|\\s+(?:رقم\\s*)?\\d{1,2}(?=\\s+(?:الي|ل|ب)\\s*\\d))?`;

/**
 * The seller's own wording for a value matched on the folded text: «كنبة أنيقة» must be
 * stored as written, not as the search form «كنبه انيقه».
 */
function originalWording(message: string, folded: string): string {
  const raw = message.trim();
  for (let start = 0; start < raw.length; start += 1) {
    const candidate = raw.slice(start).trim();
    if (normalizeDigits(normalizeSearch(candidate)).trim() === folded) return candidate;
  }
  return folded;
}

function getUpdateRequest(message: string):
  | { field: "unitPrice"; value: string }
  | { field: "availableQuantity"; value: number }
  | { field: "city"; value: string }
  | { field: "title"; value: string }
  | { field: "description"; value: string }
  | { field: "contactPhone"; value: string | null }
  | { field: "contactSharing"; value: ContactSharingRequest }
  | { field: "attribute"; key: string; value: string | number }
  | undefined {
  const text = normalizeDigits(normalizeSearch(message)).trim();
  // Amounts read with their multiplier («450 ألف» is 450000); titles and places keep the words.
  const amounts = expandAmountMultipliers(text);
  const sharing = contactSharingRequest(text);
  if (sharing) return { field: "contactSharing", value: sharing };
  // "عندي 6 قطع بدل 2": a stock correction in the seller's own words.
  const stock = amounts.match(/^(?:عندي|لدي|صار عندي|اصبح عندي)\s+(\d{1,7})\s*(?:قطع|قطعة|قطعه|حبات|حبة|حبه)?(?:\s+بدل\s+\d+)?$/u);
  if (stock) return { field: "availableQuantity", value: Number(stock[1]) };
  // «خله بـ275», «خليه بـ5 بدل 10»: a bare price for the listing in focus; «ب» makes it a price.
  const bare = amounts.replace(/ـ/g, "").match(/^(?:خله|خليه|خليها|خلها|اجعله|اجعلها|صيره|صيرها)\s+(?:ب|بسعر)\s*([0-9]+(?:[.,][0-9]+)?)(?:\s+بدل\s+[0-9.,]+)?$/u);
  if (bare) return { field: "unitPrice", value: bare[1]!.replace(",", ".") };
  if (!new RegExp(`^${UPDATE_VERBS}\\s+`).test(text)) return undefined;
  const verbs = UPDATE_VERBS;
  const ordinal = LISTING_TARGET;

  const price = amounts.match(
    new RegExp(`^${verbs}\\s+(?:السعر|سعره|سعرها|سعر)${ordinal}(?:\\s+(?:الي|الى|ل|ب))?\\s*([0-9]+(?:[.,][0-9]+)?)(?:\\s+بدل\\s+[0-9.,]+)?(?:\\s|$)`),
  );
  if (price)
    return { field: "unitPrice", value: price[1].replace(",", ".") };

  const quantity = amounts.match(
    new RegExp(`^${verbs}\\s+(?:الكمية|كمية|عدد(?:ه|ها)?|العدد)${ordinal}\\s+(?:(?:الي|الى|ل|ب)\\s*)?([0-9]+)(?:\\s+بدل\\s+[0-9]+)?(?:\\s|$)`),
  );
  if (quantity)
    return {
      field: "availableQuantity",
      value: Number(quantity[1]),
    };

  const location = text.match(
    new RegExp(`^${verbs}\\s+(?:الموقع|المدينة)${ordinal}\\s+(?:الي|الى|ل|ب)\\s*(.{1,100})$`),
  );
  if (location)
    return { field: "city", value: location[1].trim().replace(/[،,.]+$/, "") };

  const title = text.match(
    new RegExp(`^${verbs}\\s+(?:العنوان|اسم الاعلان|اسم العرض)${ordinal}\\s+(?:الي|الى|ل|ب)\\s*(.{2,200})$`),
  );
  if (title) return { field: "title", value: originalWording(message, title[1].trim()) };

  const description = text.match(
    new RegExp(`^${verbs}\\s+(?:الوصف)${ordinal}\\s+(?:الي|الى|ل|ب)\\s*(.{10,1000})$`),
  );
  if (description)
    return { field: "description", value: originalWording(message, description[1].trim()) };
  const contact = text.match(
    new RegExp(`^${verbs}\\s+(?:رقم التواصل|رقم الهاتف|التواصل)(?:\\s+لهذا\\s+(?:الاعلان|العرض))?\\s+(?:الي|الى|ل|ب)\\s*(.{1,80})$`),
  );
  if (contact) {
    const value = contact[1].trim();
    if (/^(?:محادثة فقط|داخل التطبيق فقط|بدون رقم|لا رقم)$/u.test(value))
      return { field: "contactPhone", value: null };
    return { field: "contactPhone", value };
  }
  return undefined;
}

/**
 * P2 seller consent in the seller's own words, on the listing in focus: «أظهر رقمي للمشترين»,
 * «اسمح للمشترين يشوفون رقمي وواتساب», «شارك واتسابي», «أخفِ رقمي». Short commands only; a
 * sentence that merely mentions a number is never consent. Always confirmed through the review.
 */
export type ContactSharingRequest = {
  phone: boolean;
  whatsapp: boolean;
  /** «أظهر رقمي للزوار» / «أخفِ رقمي عن الزوار»: the separate visitor consent, only when named. */
  visitors?: boolean;
  /** «أخفِ رقمي عن الزوار»: the buyer channels stay as they are; only visitors lose them. */
  keepChannels?: true;
};

export function contactSharingRequest(folded: string): ContactSharingRequest | undefined {
  const text = folded.replace(/[؟?!.،,]/gu, " ").replace(/\s+/gu, " ").trim();
  if (text.length > 90) return undefined;
  const phoneWord = /(?:^|\s)(?:رقمي|رقم(?:\s+(?:الهاتف|التواصل|الجوال|جوالي|موبايلي))|جوالي|موبايلي|تلفوني|تلفوني)(?=\s|$)/u.test(text);
  const whatsappWord = /(?:واتس(?:اب)?(?:ي)?|الواتس(?:اب)?)/u.test(text);
  if (!phoneWord && !whatsappWord) return undefined;
  const visitorWord = /(?:^|\s)(?:لل|ل|ال|عن\s+ال|من\s+ال)?(?:زوار|زائر|زائرين)(?=\s|$)/u.test(text);
  if (/(?:^|\s)(?:اخف|اخفي|خبي|خب|احجب|اوقف\s+(?:عرض|اظهار|مشاركه)|الغ\s+(?:عرض|اظهار|مشاركه)|لا\s+(?:تظهر|تعرض|تشارك|تبين))(?=\s|$)/u.test(text))
    return visitorWord ? { phone: false, whatsapp: false, visitors: false, keepChannels: true } : { phone: false, whatsapp: false };
  if (!/(?:^|\s)(?:اظهر|اعرض|شارك|بين|اسمح|خل\s+المشترين|خلي\s+المشترين|خل\s+الزوار|خلي\s+الزوار)(?=\s|$)/u.test(text)) return undefined;
  return visitorWord ? { phone: phoneWord, whatsapp: whatsappWord, visitors: true } : { phone: phoneWord, whatsapp: whatsappWord };
}

/** «خله 250» on a listing already in the seller's own context: the number is its price. */
function bareContextPrice(message: string): { field: "unitPrice"; value: string } | undefined {
  const match = normalizeDigits(normalizeSearch(message)).trim().match(/^(?:خله|خليه|خليها|خلها|اجعله|اجعلها)\s+([0-9]+(?:[.,][0-9]+)?)$/u);
  return match ? { field: "unitPrice", value: match[1]!.replace(",", ".") } : undefined;
}

type TemporaryOfferRequest =
  | { field: "temporaryOffer"; price?: string; percent?: number; durationMs: number }
  | { field: "temporaryOffer"; clear: true };

const OFFER_DURATION_UNITS: Array<[RegExp, number]> = [
  [/^ساعتين$/u, 2 * 3_600_000],
  [/^(?:ساع[ةه]|ساعات)$/u, 3_600_000],
  [/^يومين$/u, 2 * 86_400_000],
  [/^(?:يوم|ايام)$/u, 86_400_000],
  [/^اسبوعين$/u, 14 * 86_400_000],
  [/^(?:اسبوع|اسابيع)$/u, 7 * 86_400_000],
];

/**
 * A time-limited offer on the listing in focus, in the seller's words: «عرض بـ15 لمدة 3 أيام»,
 * «خصم 20% لمدة يومين», «سوّ عرض مؤقت بسعر 12 لمدة أسبوع»; «ألغِ العرض المؤقت» ends it. Separate
 * from a price change: the unit price stays, and the offer lapses by itself.
 */
export function temporaryOfferRequest(message: string): TemporaryOfferRequest | undefined {
  const text = normalizeDigits(normalizeSearch(message)).replace(/ـ/g, "").trim();
  if (/^(?:الغ|الغي|اوقف|انه|انهي|احذف|شيل)\s+(?:العرض\s+المؤقت[ةه]?|الخصم(?:\s+المؤقت)?)$/u.test(text)) return { field: "temporaryOffer", clear: true };
  if (!/^(?:(?:سوي|سو|اعمل|حط|نزل|ضيف|اضف)\s+)?(?:عرض(?:\s+مؤقت)?|خصم)\s/u.test(text)) return undefined;
  const duration = text.match(/لمد[ةه]\s+(?:(\d{1,3})\s*)?(ساعتين|ساع[ةه]|ساعات|يومين|يوم|ايام|اسبوعين|اسبوع|اسابيع)(?:\s|$)/u);
  if (!duration) return undefined;
  const unit = OFFER_DURATION_UNITS.find(([pattern]) => pattern.test(duration[2]!));
  if (!unit) return undefined;
  const count = duration[1] ? Number(duration[1]) : 1;
  const durationMs = /^(?:ساعتين|يومين|اسبوعين)$/u.test(duration[2]!) ? unit[1] : count * unit[1];
  const head = expandAmountMultipliers(text.slice(0, duration.index));
  const percent = head.match(/(\d{1,2})\s*(?:%|٪|بالمي[ةه]|في\s+المي[ةه])/u);
  if (percent) return { field: "temporaryOffer", percent: Number(percent[1]), durationMs };
  const price = head.match(/(?:ب|بسعر|سعره|سعر)\s*(\d+(?:[.,]\d+)?)/u);
  if (price) return { field: "temporaryOffer", price: price[1]!.replace(",", "."), durationMs };
  return undefined;
}

const PHOTO_ORDINALS: Record<string, number> = { الاولي: 1, الاولى: 1, الاول: 1, اولي: 1, اول: 1, الثانيه: 2, الثانية: 2, الثاني: 2, ثاني: 2, الثالثه: 3, الثالثة: 3, الثالث: 3, ثالث: 3, الرابعه: 4, الرابعة: 4, الرابع: 4, رابع: 4, الاخيره: -1, الاخيرة: -1, الاخير: -1 };
const PHOTO_INDEX = "(الاولي|الاولى|الاول|الثانيه|الثانية|الثاني|الثالثه|الثالثة|الثالث|الرابعه|الرابعة|الرابع|الاخيره|الاخيرة|الاخير|(?:رقم\\s*)?[1-4])";
export type PhotoEditRequest = { kind: "ADD" } | { kind: "REMOVE" | "REPLACE" | "MAIN"; index: number };

/**
 * Photos of the seller's own published listing, by speech (owner request 2026-12-21):
 * «أضف هذه الصورة», «احذف الصورة الثانية», «بدّل الصورة الأولى بهذه», «خلّ الصورة الثالثة هي
 * الرئيسية». The new photos are the ones attached to the same message; index -1 is the last.
 */
export function photoEditRequest(message: string): PhotoEditRequest | undefined {
  const text = normalizeDigits(normalizeSearch(message)).replace(/[؟?!.،,]+$/u, "").trim();
  const index = (raw: string) => PHOTO_ORDINALS[raw] ?? Number(raw.replace(/\D/gu, ""));
  const remove = text.match(new RegExp(`^(?:احذف|حذف|شيل|امسح|ازل|ازيل)\\s+(?:ال)?صور[ةه]\\s+${PHOTO_INDEX}$`, "u"));
  if (remove) return { kind: "REMOVE", index: index(remove[1]!) };
  const replace = text.match(new RegExp(`^(?:بدل|غير|استبدل|بدال)\\s+(?:ال)?صور[ةه]\\s+${PHOTO_INDEX}(?:\\s+(?:ب|بهذه|بهاي|بهاذي|بهذي|بالجديد[ةه]|بهالصور[ةه]|بهذه\\s+الصور[ةه]))?$`, "u"));
  if (replace) return { kind: "REPLACE", index: index(replace[1]!) };
  const main = text.match(new RegExp(`^(?:خل|خلي|اجعل|حط)\\s+(?:ال)?صور[ةه]\\s+${PHOTO_INDEX}\\s+(?:هي\\s+)?(?:ال)?(?:رئيسي[ةه]|اساسي[ةه]|اولي|الاولي|الاولى|الغلاف|غلاف)$`, "u"));
  if (main) return { kind: "MAIN", index: index(main[1]!) };
  if (/^(?:اضف|ضيف|زيد|زد|حط|ارفع|نزل)\s+(?:هذه\s+|هاي\s+|هالـ?|هذي\s+)?(?:ال)?(?:صور[ةه]|صور)(?:\s+(?:هذه|هاي|هذي|جديد[ةه]|الجديد[ةه]))?(?:\s+(?:للاعلان|على\s+الاعلان|للعرض|له|لها))?$/u.test(text)) return { kind: "ADD" };
  return undefined;
}

function getAttributeUpdateRequest(
  message: string,
  schema?: MarketplaceCategorySchema,
):
  | { field: "attribute"; key: string; value: string | number }
  | undefined {
  if (!schema) return undefined;
  const text = normalizeDigits(normalizeSearch(message)).trim();
  const command = text.match(
    /^(?:غير|عدل|حدث|غيّر|عدّل|حدّث|خلي|اجعل)\s+(.+)$/u,
  );
  if (!command) return undefined;
  const body = command[1];
  const entries = Object.entries(schema.attributes).sort(
    ([, a], [, b]) => b.label.length - a.label.length,
  );
  for (const [key, item] of entries) {
    const aliases = [...new Set([item.label, key.replace(/[_-]/g, " ")])];
    for (const alias of aliases) {
      const escaped = normalizeSearch(alias).replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&",
      );
      const match = body.match(
        new RegExp(
          `^${escaped}(?:\\s+(?:(?:في|لهذا)\\s+)?(?:الاعلان|العرض)(?:\\s+(?:الاول|الاولى|الثاني|الثانية|الثالث|الثالثة|[1-3]))?)?\\s*(?:الي|الى|ل|ب)?\\s*(.{1,100})$`,
          "u",
        ),
      );
      const rawValue = match?.[1]?.trim();
      if (!rawValue) continue;
      if (item.type !== "number")
        return { field: "attribute", key, value: rawValue };
      const numeric = rawValue.match(
        /^([0-9]+(?:[.,][0-9]+)?)\s*(?:(?:الف|الاف|k)(?:\s*(?:كم|كيلو(?:متر)?))?)?$/iu,
      );
      if (!numeric) continue;
      const multiplier = /(?:الف|الاف|k)/iu.test(rawValue) ? 1000 : 1;
      const value = Number(numeric[1].replace(",", ".")) * multiplier;
      if (Number.isFinite(value)) return { field: "attribute", key, value };
    }
  }
  return undefined;
}

function openListingPhrase(message: string) {
  const text = normalizeSearch(message).trim();
  if (resultPosition(text) !== undefined) return undefined;
  const match = text.match(/^(?:افتح|اعرض|شوف)\s+(?:اعلان|عرض)\s+(.+)$/);
  return match?.[1]?.trim();
}

function isConfirmPhrase(message: string) {
  return /^(?:(?:تمام|طيب|اوكي|خلاص)\s+)?(?:نعم|اكيد|اكد|تأكيد|تاكيد|موافق|أكد|أكد التعديل|تأكيد التعديل|نعم اكد|نعم تأكيد|نفذ|نفذه|نفذ التعديل|فعله|فعل العرض|تمام)[!.؟]?$/i.test(
    normalizeSearch(message).trim(),
  );
}

function isCancelPhrase(message: string) {
  return /^(?:الغاء|الغ|الغي|الغه|الغها|كنسل|إلغاء|لا|الغاء التعديل|إلغاء التعديل|تراجع)[!.؟]?$/i.test(
    normalizeSearch(message).trim(),
  );
}

/** A seller reporting a sale ("الثالث اتباع", "بعته"); questions are never read as one. */
function soldPhrase(message: string) {
  const text = normalizeSearch(message);
  if (/[؟?]|(?:^|\s)هل(?:\s|$)/u.test(text)) return false;
  return /(?:^|\s)(?:اتباع|انباع|اتباعت|انباعت|بعته|بعتها|تم بيعه|تم بيعها)(?:\s|$|[،,.])/u.test(text);
}

function statusOrArchiveOperation(message: string) {
  // «وقف الإعلان الثاني مؤقتًا»: how long the pause lasts does not change which listing it is.
  const text = normalizeSearch(message).trim().replace(/[،,.!؟]+/g, " ").replace(/\s+/g, " ").trim()
    .replace(/\s+(?:مؤقتا|موقتا|مؤقت|موقت|حاليا|الحين|الان|شوي)$/u, "");
  const target = `(?:\\s+(?:الاعلان|العرض))?\\s*(?:${ORDINAL_WORD}|رقم\\s*\\d{1,2}|القديم|الاقدم)?`;
  if (soldPhrase(text) || new RegExp(`(?:^|\\s)(?:شيله|شيلها|احذفه|احذفها|ازله|ازيله|ازيلها|ارشفه|ارشفها)$`).test(text))
    return "ARCHIVE" as const;
  if (new RegExp(`^(?:وقف|اوقف|ايقاف|عطل)${target}$`).test(text)) return "PAUSE" as const;
  if (new RegExp(`^(?:رجع|اعِد|اعد|استأنف|استانف|شغل)\\s+(?:تفعيل\\s+)?${ORDINAL_WORD}$`).test(text)) return "RESUME" as const;
  const ordinal =
    "(?:\\s+(?:الاعلان|العرض))?\\s*(?:الاول(?:ى|ي)?|الثاني(?:ة)?|الثالث(?:ة)?|[1-3])?";
  if (new RegExp(`^(?:وقف|اوقف|ايقاف|عطل)\\s+(?:الاعلان|العرض)(?:ه|ها)?${ordinal}$`).test(text))
    return "PAUSE" as const;
  if (new RegExp(`^(?:رجع|اعِد|اعد|استأنف|شغل)\\s+(?:تفعيل\\s+)?(?:الاعلان|العرض)(?:ه|ها)?${ordinal}$`).test(text))
    return "RESUME" as const;
  if (new RegExp(`^(?:احذف|حذف|ارشف|أرشف)\\s+(?:الاعلان|العرض)(?:ه|ها)?${ordinal}$`).test(text))
    return "ARCHIVE" as const;
  // «وقّف إعلان الطاولة»: the listing named after the verb (resolved by namedStatusTarget).
  const named = namedStatusTarget(message);
  if (named) return named.action;
  return undefined;
}

/** «وقف إعلان الطاولة», «رجع عرض الأكواب», «احذف اعلان الكنبة»: a status verb and a listing name. */
function namedStatusTarget(message: string): { action: "PAUSE" | "RESUME" | "ARCHIVE"; name: string } | undefined {
  const text = normalizeSearch(message).trim().replace(/[،,.!؟]+/g, " ").replace(/\s+/g, " ").trim()
    .replace(/\s+(?:مؤقتا|موقتا|مؤقت|موقت|حاليا|الحين|الان|شوي)$/u, "");
  const match = text.match(/^(وقف|اوقف|ايقاف|عطل|رجع|اعد|استانف|شغل|فعل|احذف|حذف|ارشف)\s+(?:ال)?(?:اعلان|عرض)\s+(\S.{1,40})$/u);
  if (!match) return undefined;
  const name = match[2]!.trim();
  if (new RegExp(`^(?:رقم\\s*)?(?:${ORDINAL_WORD}|\\d{1,2})$`, "u").test(name)) return undefined;
  const verb = match[1]!;
  const action = /^(?:وقف|اوقف|ايقاف|عطل)$/u.test(verb) ? "PAUSE" : /^(?:احذف|حذف|ارشف)$/u.test(verb) ? "ARCHIVE" : "RESUME";
  return { action, name };
}

/** «وقفه», «رجعها»: a status verb whose object is the listing already open. */
function pronounStatusOperation(message: string) {
  const text = normalizeSearch(message).trim().replace(/[،,.!؟]+/g, "").trim();
  if (/^(?:وقفه|وقفها|اوقفه|اوقفها|عطله|عطلها)$/u.test(text)) return "PAUSE" as const;
  if (/^(?:رجعه|رجعها|شغله|شغلها|فعله|فعلها)$/u.test(text)) return "RESUME" as const;
  return undefined;
}

function isListingManagementSurface(message: string) {
  return /^(?:(?:اعرض|افتح|شوف|وريني|ارني)(?:\s+لي)?\s+)?(?:عروضي|اعلاناتي|ادارة عروضي|قوائمي|عروضي المنشورة)$/.test(
    normalizeSearch(message).trim(),
  );
}

async function latestConversationSets(
  conversationId: string,
  marketId: string,
) {
  return db
    .select()
    .from(aiResultSets)
    .where(
      and(
        eq(aiResultSets.conversationId, conversationId),
        eq(aiResultSets.marketId, marketId),
      ),
    )
    .orderBy(desc(aiResultSets.createdAt))
    .limit(20);
}

async function currentSellerContext(
  conversationId: string,
  market: Market,
  ownerId: string,
) {
  const sets = await latestConversationSets(conversationId, market.id);
  const latest = sets.find(
    (set) => !set.expiresAt || set.expiresAt.getTime() > Date.now(),
  );
  if (!latest) return null;
  const preview = PreviewQuery.safeParse(latest.query);
  if (preview.success) {
    if (preview.data.ownerId !== ownerId) return null;
    if (preview.data.status === "PENDING") return { pendingPreview: latest };
    return { resourceIds: latest.resourceIds, resultSetId: latest.id };
  }
  const context = SellerContextQuery.safeParse(latest.query);
  if (!context.success || context.data.ownerId !== ownerId) return null;
  return { resourceIds: latest.resourceIds, resultSetId: latest.id };
}

/**
 * E2E blocker (2026-12-21): a listing can be «منشور» and still not reach buyers, because public
 * search shows only listings that meet the publication rule (a photo uploaded to Jassim, a phone
 * the seller agreed to show, a price). The seller is told which ones and what each still needs.
 */
export function hiddenPublishedNote(listings: ReadonlyArray<{ status?: string; title?: string; publicationGaps?: unknown }>): string {
  const hidden = listings.filter((listing) => listing.status === "PUBLISHED" && Array.isArray(listing.publicationGaps) && listing.publicationGaps.length);
  if (!hidden.length) return "";
  const named = hidden.slice(0, 3).map((listing) => {
    const gaps = (listing.publicationGaps as PublicationGap[]).map((gap) => PUBLICATION_GAP_TEXT[gap]).filter(Boolean).join("، ");
    return `«${String(listing.title ?? "بدون عنوان").slice(0, 60)}» (ينقصه: ${gaps})`;
  });
  const more = hidden.length > 3 ? ` و${hidden.length - 3} غيرها` : "";
  return ` تنبيه: ${hidden.length === 1 ? "إعلان منشور لا يظهر" : `${hidden.length} إعلانات منشورة لا تظهر`} للمشترين في البحث حتى تُكمله: ${named.join("؛ ")}${more}. افتح الإعلان وأضف ما ينقص.`;
}

export async function resolveCurrentOwnedListings(
  market: Market,
  ownerId: string,
  resourceIds?: string[],
) {
  return searchMarketplaceListings(market, {
    ownSellerId: ownerId,
    ...(resourceIds ? { allowedIds: resourceIds } : {}),
    limit: 24,
  });
}

export async function makeSellerContextResult(
  context: {
    conversationId: string;
    market: Market;
    actorId: string;
  },
  listings: Awaited<ReturnType<typeof resolveCurrentOwnedListings>>,
  prompt: string,
  resourceId?: string,
): Promise<SurfaceTurn> {
  const resultSetId = randomUUID();
  const resourceIds = listings.map((listing) => listing.id);
  return {
    tool: "sellerListingManagement",
    version: 1,
    result: {
      kind: "SURFACE",
      surface: "MY_LISTINGS",
      resultSetId,
      resourceIds,
      resourceId,
      query: { kind: "SELLER_CONTEXT", ownerId: context.actorId },
      listings: [],
      prompt,
    },
  };
}

async function ownedListingRow(
  listingId: string,
  market: Market,
  ownerId: string,
) {
  const [row] = await db
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.id, listingId),
        eq(offers.sellerId, ownerId),
        eq(offers.marketId, market.id),
      ),
    )
    .limit(1);
  if (!row || !["PUBLISHED", "PAUSED"].includes(row.status)) return null;
  return row;
}

/**
 * Replies that asked the seller to restate an edit the fixed parsers could not read (no listing,
 * or no change). The runtime may try the model's proposal before showing them.
 */
const UNCLEAR_EDITS = new WeakSet<object>();
function unclearEdit<T extends object>(turn: T): T {
  UNCLEAR_EDITS.add(turn);
  return turn;
}
export function isUnclearListingEdit(turn: object): boolean {
  return UNCLEAR_EDITS.has(turn);
}

/** At most this many field changes share one review. */
export const MAX_LISTING_EDIT_CHANGES = 4;

const PHOTO_WORDS = ["", "الأولى", "الثانية", "الثالثة", "الرابعة"];
const photoCountLabel = (count: number) => (count === 1 ? "صورة واحدة" : count === 2 ? "صورتان" : `${count} صور`);

/** The listing's next photo list for one spoken photo change, or why it cannot be done. */
export function photoChange(current: readonly string[], request: PhotoEditRequest, attached: readonly string[]): { images: string[]; label: string } | { refusal: string } {
  const fresh = attached.filter((path) => !current.includes(path));
  if (request.kind === "ADD") {
    if (!attached.length) return { refusal: "أرفق الصورة مع رسالتك من زر الصور في المحادثة، ثم اكتب «أضف الصورة»." };
    if (!fresh.length) return { refusal: "هذه الصورة موجودة في الإعلان أصلًا." };
    if (current.length + fresh.length > MAX_LISTING_PHOTOS)
      return { refusal: `للإعلان ${photoCountLabel(current.length)} والحد ${MAX_LISTING_PHOTOS}. احذف صورة أولًا أو بدّل واحدة.` };
    return { images: [...current, ...fresh], label: fresh.length === 1 ? "تُضاف صورة جديدة في الآخر" : `تُضاف ${fresh.length} صور جديدة في الآخر` };
  }
  const position = request.index === -1 ? current.length : request.index;
  if (!Number.isInteger(position) || position < 1 || position > current.length)
    return { refusal: `للإعلان ${photoCountLabel(current.length)} فقط؛ اختر رقمًا من 1 إلى ${current.length}.` };
  const word = PHOTO_WORDS[position] ?? `رقم ${position}`;
  if (request.kind === "REPLACE") {
    if (fresh.length !== 1) return { refusal: "أرفق صورة واحدة جديدة مع رسالتك لأبدّل بها." };
    const images = [...current];
    images[position - 1] = fresh[0]!;
    return { images, label: `تُبدَّل الصورة ${word}` };
  }
  if (attached.length) return { refusal: "لا حاجة لإرفاق صورة مع هذا الطلب؛ أرسله بدون صورة." };
  if (request.kind === "REMOVE") {
    if (current.length === 1) return { refusal: "لا يبقى الإعلان بلا صورة؛ أرفق صورة جديدة واكتب «بدّل الصورة الأولى»." };
    return { images: current.filter((_, i) => i !== position - 1), label: `تُحذف الصورة ${word}` };
  }
  if (position === 1) return { refusal: "هذه هي الصورة الرئيسية أصلًا." };
  return { images: [current[position - 1]!, ...current.filter((_, i) => i !== position - 1)], label: `تصبح الصورة ${word} هي الرئيسية` };
}

async function createListingPreview(
  context: {
    conversationId: string;
    market: Market;
    actorId: string;
  },
  listingId: string,
  operation: "UPDATE" | "PAUSE" | "RESUME" | "ARCHIVE",
  message: string,
  /** A change already read from the conversation (context-intent.ts), instead of parsing `message`. */
  explicit?: { field: "unitPrice"; value: string } | { field: "temporaryOffer"; price?: string; percent?: number; durationMs: number },
  /** Listing photos attached to the same message (owner-checked by the turn route). */
  photos: readonly string[] = [],
  /** quick-offer.ts: what the seller should notice on an offer's review. */
  note = "",
): Promise<SurfaceTurn> {
  const row = await ownedListingRow(
    listingId,
    context.market,
    context.actorId,
  );
  if (!row) {
    return makeSellerContextResult(
      context,
      [],
      "لم يعد هذا العرض متاحًا للإدارة في سوقك الحالي. افتح «إعلاناتي» وحدد عرضًا منشورًا أو متوقفًا.",
    );
  }

  let fieldLabel = "الحالة";
  let beforeValue = row.status === "PUBLISHED" ? "منشور" : "متوقف";
  let afterValue = "";
  let updateBody: Record<string, unknown> | undefined;
  /** With DINAR_QUICK_OFFER, a temporary offer reviewed on its own can be edited on its card. */
  let offerTerms: { price?: string; percent?: number; durationMs: number } | undefined;

  const photo = operation === "UPDATE" && !explicit ? photoEditRequest(message) : undefined;
  if (photo) {
    const current = [row.data.imageUrl, ...(Array.isArray(row.data.imageUrls) ? row.data.imageUrls : [])]
      .filter((value): value is string => typeof value === "string" && value.trim() !== "");
    const change = photoChange(current, photo, photos);
    const refuse = async (text: string) =>
      makeSellerContextResult(context, await resolveCurrentOwnedListings(context.market, context.actorId, [listingId]), `${text} لم يتغير شيء.`, listingId);
    if ("refusal" in change) return refuse(change.refusal);
    if ((await listingSource(listingId)) === "PROVIDER") return refuse(sourceControlledMessage(["imageUrl"]));
    const body = buildListingUpdateBody(row, context.market);
    body.imageUrl = change.images[0]!;
    body.imageUrls = change.images.slice(1);
    fieldLabel = "الصور";
    beforeValue = photoCountLabel(current.length);
    afterValue = `${photoCountLabel(change.images.length)} — ${change.label}`;
    updateBody = body;
  } else if (operation === "UPDATE") {
    const categoryRow = await resolveMarketplaceCategory(
      typeof row.data.categoryId === "string" ? row.data.categoryId : undefined,
      typeof row.data.category === "string" ? row.data.category : "",
    );
    const schema = categoryRow ? schemaFromRow(categoryRow) : undefined;
    const parseChange = (text: string) =>
      getUpdateRequest(text) ?? temporaryOfferRequest(text) ?? bareContextPrice(text) ?? getAttributeUpdateRequest(text, schema);
    // Several changes, one per line («غير السعر إلى 10» / «غير الكمية إلى 3»): one review for all.
    const lines = explicit ? [] : message.split("\n").map((line) => line.trim()).filter(Boolean);
    const several = lines.length > 1 && lines.length <= MAX_LISTING_EDIT_CHANGES ? lines.map(parseChange) : [];
    const allLines = several.length > 0 && several.every(Boolean);
    const single = explicit ?? (allLines ? undefined : parseChange(message));
    const requestedList = allLines
      ? (several as NonNullable<typeof single>[])
      : single ? [single] : [];
    const keys = requestedList.map((item) => (item.field === "attribute" ? `attribute:${item.key}` : item.field));
    const clash = new Set(keys).size !== keys.length
      ? "ذكرت الحقل نفسه أكثر من مرة."
      : keys.includes("unitPrice") && keys.includes("temporaryOffer")
        ? "غيّر السعر أولًا، ثم اطلب الخصم المؤقت على السعر الجديد."
        : undefined;
    if (!requestedList.length || clash) {
      const reply = await makeSellerContextResult(
        context,
        await resolveCurrentOwnedListings(context.market, context.actorId, [
          listingId,
        ]),
        clash
          ? `${clash} لم يتم حفظ أي تغيير.`
          : "اكتب التغيير بوضوح، مثل: «غير السعر إلى 12» أو «خلي الكمية 3» أو «غير رقم التواصل لهذا الإعلان إلى …». لم يتم حفظ أي تغيير.",
        listingId,
      );
      return clash ? reply : unclearEdit(reply);
    }
    // G1: a provider-synchronized field is changed at its source, never by a local override.
    const sourced = requestedList.filter((item) => item.field !== "contactPhone" && item.field !== "contactSharing" && item.field !== "temporaryOffer");
    if (sourced.length && (await listingSource(listingId)) === "PROVIDER")
      return makeSellerContextResult(
        context,
        await resolveCurrentOwnedListings(context.market, context.actorId, [listingId]),
        sourceControlledMessage(sourced.map((item) => item.field)),
        listingId,
      );
    const body = buildListingUpdateBody(row, context.market);
    if (schema?.rules.inventory.semantics === "NON_STOCK") {
      body.inventoryMode = "UNLIMITED";
      body.availableQuantity = null;
    }
    const labels: string[] = [];
    const befores: string[] = [];
    const afters: string[] = [];
    for (const requested of requestedList) {
      fieldLabel =
        requested.field === "unitPrice"
          ? "السعر"
          : requested.field === "availableQuantity"
            ? "الكمية"
            : requested.field === "city"
              ? "الموقع"
              : requested.field === "title"
                ? "العنوان"
              : requested.field === "description"
                ? "الوصف"
                : requested.field === "attribute"
                  ? schema?.attributes[requested.key]?.label ?? requested.key
                  : requested.field === "contactSharing"
                    ? (requested.value.visitors === undefined ? "إظهار التواصل للمشترين" : "إظهار التواصل للزوار")
                    : requested.field === "temporaryOffer"
                      ? "عرض مؤقت"
                      : "رقم التواصل";
      if (requested.field === "unitPrice") {
        const pricing = schema?.rules.pricing;
        const pricingMode: ListingPricingMode | undefined =
          row.pricingMode === "OPEN_TO_OFFERS"
            ? "OPEN_TO_OFFERS"
            : row.pricingMode === "NEGOTIABLE"
              ? "NEGOTIABLE"
              : row.pricingMode === "FIXED"
                ? "FIXED"
                : undefined;
        if (
          !pricingMode ||
          (pricing && !pricing.allowedModes.includes(pricingMode))
        )
          return makeSellerContextResult(
            context,
            await resolveCurrentOwnedListings(context.market, context.actorId, [
              listingId,
            ]),
            "هذا التصنيف لا يسمح بتحديد سعر ثابت. لم يتم حفظ أي تغيير.",
            listingId,
          );
        const nextMinor = parseListingPriceMinor(
          requested.value,
          context.market.currencyCode,
        );
        if (
          pricing &&
          (nextMinor < pricing.minAmountMinor ||
            nextMinor > pricing.maxAmountMinor)
        )
          return makeSellerContextResult(
            context,
            await resolveCurrentOwnedListings(context.market, context.actorId, [
              listingId,
            ]),
            "السعر خارج النطاق المعتمد لهذا التصنيف. لم يتم حفظ أي تغيير.",
            listingId,
          );
        beforeValue =
          row.unitPriceMinor === null
            ? "بالإتفاق مع البائع"
            : formatMinor(row.unitPriceMinor, context.market.minorUnitScale);
        afterValue = formatMinor(nextMinor, context.market.minorUnitScale);
        body.unitPrice = afterValue;
        body.pricingMode = pricingMode;
      } else if (requested.field === "availableQuantity") {
        if (
          !Number.isSafeInteger(requested.value) ||
          requested.value < 1 ||
          requested.value > 1_000_000
        )
          return makeSellerContextResult(
            context,
            await resolveCurrentOwnedListings(context.market, context.actorId, [
              listingId,
            ]),
            "الكمية يجب أن تكون عددًا صحيحًا بين 1 و1,000,000. لم يتم حفظ أي تغيير.",
            listingId,
          );
        if (
          schema?.rules.inventory.semantics === "NON_STOCK" ||
          (schema?.rules.inventory.semantics === "SINGLE" &&
            requested.value !== 1)
        )
          return makeSellerContextResult(
            context,
            await resolveCurrentOwnedListings(context.market, context.actorId, [
              listingId,
            ]),
            schema?.rules.inventory.semantics === "SINGLE"
              ? "هذا التصنيف مخصص لوحدة واحدة. لم يتم حفظ أي تغيير."
              : "هذا التصنيف لا يستخدم كمية مخزون. لم يتم حفظ أي تغيير.",
            listingId,
          );
        beforeValue =
          row.inventoryMode === "UNLIMITED"
            ? "غير محدودة"
            : String(row.availableQuantity ?? 0);
        afterValue = String(requested.value);
        body.inventoryMode = "LIMITED";
        body.availableQuantity = requested.value;
      } else if (requested.field === "city") {
        beforeValue = String(row.data.city ?? "غير محدد");
        afterValue = requested.value;
        body.city = requested.value;
      } else if (requested.field === "title") {
        beforeValue = String(row.data.title ?? "");
        afterValue = requested.value;
        body.title = requested.value;
      } else if (requested.field === "description") {
        beforeValue = String(row.data.description ?? "");
        afterValue = requested.value;
        body.description = requested.value;
      } else if (requested.field === "attribute") {
        const attributes =
          row.data.attributes &&
          typeof row.data.attributes === "object" &&
          !Array.isArray(row.data.attributes)
            ? (row.data.attributes as Record<string, string | number>)
            : {};
        beforeValue = String(attributes[requested.key] ?? "غير محدد");
        afterValue = String(requested.value);
        body.attributes = { ...attributes, [requested.key]: requested.value };
      } else if (requested.field === "temporaryOffer") {
        const scale = context.market.minorUnitScale;
        const running = activeTemporaryOffer(row.data, row.unitPriceMinor, row.pricingMode, new Date());
        const until = (iso: string) =>
          new Intl.DateTimeFormat("ar", { timeZone: "Asia/Amman", dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
        beforeValue = running ? `${formatMinor(running.priceMinor, scale)} حتى ${until(running.endsAt)}` : "لا يوجد";
        const refuse = async (reason: string) =>
          makeSellerContextResult(
            context,
            await resolveCurrentOwnedListings(context.market, context.actorId, [listingId]),
            `${reason} لم يتم حفظ أي تغيير.`,
            listingId,
          );
        if ("clear" in requested) {
          if (!running) return refuse("لا يوجد عرض مؤقت جارٍ على هذا الإعلان.");
          afterValue = "ينتهي العرض الآن ويعود السعر المعروض إلى سعر الإعلان";
          body.temporaryOffer = null;
        } else {
          const base = row.pricingMode === "FIXED" ? row.unitPriceMinor : null;
          const offerMinor =
            requested.percent !== undefined
              ? base === null ? null : Math.round((base * (100 - requested.percent)) / 100)
              : (() => {
                  try {
                    return parseListingPriceMinor(requested.price!, context.market.currencyCode);
                  } catch {
                    return null;
                  }
                })();
          const now = new Date();
          const endsAt = new Date(now.getTime() + requested.durationMs);
          const problem = temporaryOfferProblem({ priceMinor: offerMinor, endsAt, now, pricingMode: row.pricingMode, unitPriceMinor: row.unitPriceMinor });
          if (problem) return refuse(problem);
          const percent = Math.round(((base! - offerMinor!) / base!) * 100);
          afterValue = `${formatMinor(offerMinor!, scale)} بدل ${formatMinor(base!, scale)} (خصم ${percent}%) حتى ${until(endsAt.toISOString())}؛ سعر الإعلان لا يتغير`;
          body.temporaryOffer = { unitPrice: formatMinor(offerMinor!, scale), endsAt };
        }
      } else if (requested.field === "contactSharing") {
        const current = contactSharingOf(row.data);
        let value = requested.value;
        if (value.keepChannels) {
          if (!current?.visitors)
            return makeSellerContextResult(
              context,
              await resolveCurrentOwnedListings(context.market, context.actorId, [listingId]),
              "رقمك غير ظاهر للزوار أصلًا؛ لا يوجد ما أخفيه. لم يتم حفظ أي تغيير.",
              listingId,
            );
          value = { phone: current.phone, whatsapp: current.whatsapp, visitors: false };
        }
        beforeValue = contactSharingLabel(current);
        afterValue = contactSharingLabel(value);
        const number = typeof row.data.contactPhone === "string" && row.data.contactPhone.trim() ? "رقم الإعلان" : "رقم حسابك";
        if (value.phone || value.whatsapp)
          afterValue = `${afterValue} (${number}؛ موافقتك لا تعني أن الرقم متحقق منه)`;
        body.contactSharing = { phone: value.phone, whatsapp: value.whatsapp, ...(value.visitors === undefined ? {} : { visitors: value.visitors }) };
      } else {
        const normalizedPhone =
          requested.value === null
            ? null
            : normalizeListingContactPhone(requested.value);
        beforeValue =
          typeof row.data.contactPhone === "string"
            ? row.data.contactPhone
            : "محادثة جاسم فقط";
        afterValue = normalizedPhone ?? "محادثة جاسم فقط";
        body.contactPhone = normalizedPhone;
      }
      labels.push(fieldLabel);
      befores.push(beforeValue);
      afters.push(afterValue);
    }
    const only = requestedList.length === 1 ? requestedList[0] : undefined;
    if (only?.field === "temporaryOffer" && !("clear" in only) && process.env.DINAR_QUICK_OFFER?.trim().toLowerCase() === "true") offerTerms = only;
    if (requestedList.length > 1) {
      const clip = (value: string) => (value.length > 110 ? `${value.slice(0, 109)}…` : value);
      const joined = labels.join("، ");
      fieldLabel = joined.length <= 40 ? joined : `${requestedList.length} تغييرات`;
      beforeValue = labels.map((label, index) => `${label}: ${clip(befores[index]!)}`).join(" · ").slice(0, 500);
      afterValue = labels.map((label, index) => `${label}: ${clip(afters[index]!)}`).join(" · ").slice(0, 500);
    }
    updateBody = body;
  } else if (operation === "PAUSE") {
    afterValue = "متوقف";
  } else if (operation === "RESUME") {
    afterValue = "منشور";
  } else if (soldPhrase(message)) {
    // Block B has no separate SOLD state for listings: a sold item is archived, history kept.
    fieldLabel = "الحالة";
    beforeValue = row.status === "PUBLISHED" ? "منشور" : "متوقف";
    afterValue = "تم البيع — سيُؤرشف ويختفي من البحث، وتبقى الطلبات والسجلات";
  } else {
    fieldLabel = "الأرشفة";
    beforeValue = row.status === "PUBLISHED" ? "منشور" : "متوقف";
    afterValue = "مؤرشف — سيختفي من البحث مع بقاء الطلبات السابقة";
  }

  const previewId = randomUUID();
  const offer = offerTerms && { ...(offerTerms.price !== undefined ? { price: offerTerms.price } : { percent: offerTerms.percent }), durationMs: offerTerms.durationMs };
  const query = {
    kind: "LISTING_PREVIEW",
    ...(offer ? { offer } : {}),
    ownerId: context.actorId,
    listingId: row.id,
    operation,
    status: "PENDING",
    expectedUpdatedAt: row.updatedAt.toISOString(),
    ...(updateBody ? { updateBody } : {}),
    fieldLabel,
    beforeValue,
    afterValue,
    listingTitle: String(row.data.title ?? "إعلان"),
    request: message.slice(0, 2000),
    ...(operation === "ARCHIVE" && soldPhrase(message) ? { reason: "SOLD" as const } : {}),
  };
  return {
    tool: "sellerListingManagement",
    version: 1,
    result: {
      kind: "SURFACE",
      surface: "MY_LISTINGS",
      resultSetId: previewId,
      resourceIds: [row.id],
      resourceId: row.id,
      query,
      listings: [],
      managementPreview: {
        previewId,
        action: operation,
        listingId: row.id,
        listingTitle: String(row.data.title ?? "إعلان"),
        fieldLabel,
        beforeValue,
        afterValue,
        status: "PENDING",
        ...(offer ? { offer: { durationMs: offer.durationMs, ...(note ? { note } : {}) } } : {}),
      },
      prompt: offer
        ? `جهّزت العرض ولم يتغير الإعلان بعد. ${note ? `${note} ` : ""}اضغط «فعّل العرض» إن كان مناسبًا.`
        : operation === "ARCHIVE"
          ? "راجع الأرشفة قبل التأكيد. لا تُحذف الطلبات أو السجلات التاريخية."
          : "هذه معاينة فقط؛ لم يتغير الإعلان. أكّد أو ألغِ.",
    },
  };
}

/**
 * A price change for the seller's own listing in context: the same owner-checked review the
 * typed «غير السعر إلى …» opens. Nothing changes until the seller confirms it.
 */
export async function reviewListingPriceChange(
  context: { conversationId: string; market: Market; actorId: string },
  listingId: string,
  amount: number,
): Promise<SurfaceTurn> {
  return createListingPreview(context, listingId, "UPDATE", "", { field: "unitPrice", value: String(amount) });
}

/** The review of a temporary offer whose terms are already read (quick-offer.ts); nothing changes until it is confirmed. */
export async function reviewTemporaryOffer(
  context: { conversationId: string; market: Market; actorId: string },
  listingId: string,
  terms: { price?: string; percent?: number; durationMs: number },
  note: string,
): Promise<SurfaceTurn> {
  return createListingPreview(context, listingId, "UPDATE", "", { field: "temporaryOffer", ...terms }, [], note);
}

/** The open offer review of this seller, as it was asked. */
export function storedOfferTerms(query: unknown, ownerId: string): { listingId: string; price?: string; percent?: number; durationMs: number } | undefined {
  const preview = PreviewQuery.safeParse(query);
  if (!preview.success || preview.data.ownerId !== ownerId || preview.data.status !== "PENDING" || !preview.data.offer) return undefined;
  return { listingId: preview.data.listingId, ...preview.data.offer };
}

/** The listing's price as shown, when the old price the seller named is another one. */
export async function otherListingPrice(context: { market: Market; actorId: string }, listingId: string, named: number): Promise<string | undefined> {
  const row = await ownedListingRow(listingId, context.market, context.actorId);
  if (row?.pricingMode !== "FIXED" || row.unitPriceMinor === null) return undefined;
  const price = formatMinor(row.unitPriceMinor, context.market.minorUnitScale);
  return Number(price) === named ? undefined : `${price} ${context.market.currencyCode}`;
}

export async function applyListingPreviewAction(input: {
  previewId: string;
  ownerId: string;
  market: Market;
  action: "CONFIRM" | "CANCEL";
}) {
  return db.transaction(async (tx) => {
    const [set] = await tx
      .select()
      .from(aiResultSets)
      .where(
        and(
          eq(aiResultSets.id, input.previewId),
          eq(aiResultSets.marketId, input.market.id),
        ),
      )
      .for("update")
      .limit(1);
    if (!set) throw Object.assign(new Error("المعاينة غير موجودة"), { status: 404 });
    const [conversation] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, set.conversationId),
          eq(conversations.ownerUserId, input.ownerId),
          eq(conversations.marketId, input.market.id),
          eq(conversations.kind, "AI"),
        ),
      )
      .limit(1);
    if (!conversation)
      throw Object.assign(new Error("المعاينة غير موجودة"), { status: 404 });

    const parsed = PreviewQuery.safeParse(set.query);
    if (
      !parsed.success ||
      parsed.data.ownerId !== input.ownerId ||
      !set.resourceIds.includes(parsed.data.listingId)
    )
      throw Object.assign(new Error("المعاينة غير صالحة"), { status: 409 });
    const preview = parsed.data;
    if (preview.status !== "PENDING")
      return { status: preview.status, listingId: preview.listingId };
    if (set.expiresAt && set.expiresAt.getTime() <= Date.now()) {
      await tx
        .update(aiResultSets)
        .set({ query: { ...preview, status: "EXPIRED" } })
        .where(eq(aiResultSets.id, set.id));
      return { status: "EXPIRED" as const, listingId: preview.listingId };
    }
    if (input.action === "CANCEL") {
      await tx
        .update(aiResultSets)
        .set({ query: { ...preview, status: "CANCELLED" } })
        .where(eq(aiResultSets.id, set.id));
      return { status: "CANCELLED" as const, listingId: preview.listingId };
    }

    if (preview.operation === "UPDATE") {
      const body = UpdateListingBody.parse(preview.updateBody);
      await updateOwnedListing(
        {
          listingId: preview.listingId,
          ownerId: input.ownerId,
          market: input.market,
          body,
          expectedUpdatedAt: preview.expectedUpdatedAt,
        },
        tx,
      );
    } else if (preview.operation === "PAUSE" || preview.operation === "RESUME") {
      await changeOwnedListingStatus(
        {
          listingId: preview.listingId,
          ownerId: input.ownerId,
          market: input.market,
          action: preview.operation,
          expectedUpdatedAt: preview.expectedUpdatedAt,
        },
        tx,
      );
    } else {
      await archiveOwnedListing(
        {
          listingId: preview.listingId,
          ownerId: input.ownerId,
          market: input.market,
          expectedUpdatedAt: preview.expectedUpdatedAt,
        },
        tx,
      );
    }
    await tx
      .update(aiResultSets)
      .set({ query: { ...preview, status: "CONFIRMED" } })
      .where(eq(aiResultSets.id, set.id));
    return { status: "CONFIRMED" as const, listingId: preview.listingId };
  });
}

export async function executeSellerListingManagementTurn(input: {
  conversationId: string;
  currentMessageId: string;
  message: string;
  market: Market;
  actorId?: string;
  /** Set when a time-or-name reference already resolved the seller's listing (one level only). */
  focusListingId?: string;
  /** Listing photos attached to this message («أضف الصورة», «بدّل الصورة الأولى»). */
  imageObjectPaths?: string[];
}): Promise<SurfaceTurn | null> {
  if (!input.actorId) return null;
  const actorId = input.actorId;
  const focus = input.focusListingId;
  const context = {
    conversationId: input.conversationId,
    market: input.market,
    actorId,
  };
  const latestSets = await latestConversationSets(
    input.conversationId,
    input.market.id,
  );
  const latestPreview = latestSets
    .map((set) => ({ set, parsed: PreviewQuery.safeParse(set.query) }))
    .find(
      ({ parsed }) =>
        parsed.success &&
        parsed.data.ownerId === actorId &&
        parsed.data.status === "PENDING",
    );
  if (latestPreview) {
    if (isConfirmPhrase(input.message) || isCancelPhrase(input.message)) {
      const preview = latestPreview.parsed.success ? latestPreview.parsed.data : undefined;
      const expire = () =>
        db
          .update(aiResultSets)
          .set({ query: { ...preview, status: "EXPIRED" } })
          .where(eq(aiResultSets.id, latestPreview.set.id));
      // A confirmation applies only to the review the seller is looking at: once the conversation
      // moved on, an old preview is never executed. Same rule as every other pending action.
      if (preview && (latestSets[0]?.id !== latestPreview.set.id || (await pendingActionLapsed({ ...latestPreview.set, expiresAt: null })))) {
        await expire();
        return makeSellerContextResult(
          context,
          [],
          "انتهت صلاحية المعاينة السابقة لأن المحادثة تابعت بعدها. لم يتغير الإعلان؛ اطلب التغيير من جديد.",
          preview.listingId,
        );
      }
      let outcome: Awaited<ReturnType<typeof applyListingPreviewAction>>;
      try {
        outcome = await applyListingPreviewAction({
          previewId: latestPreview.set.id,
          ownerId: actorId,
          market: input.market,
          action: isConfirmPhrase(input.message) ? "CONFIRM" : "CANCEL",
        });
      } catch (error) {
        const status = (error as { status?: unknown }).status;
        if (!preview || typeof status !== "number" || status >= 500) throw error;
        await expire();
        // The listing changed since the review: the old confirmation is void; review again
        // with the current values instead of applying what the seller saw before.
        if (status === 409 && (preview.request || preview.offer)) {
          const fresh = preview.offer
            ? await reviewTemporaryOffer(context, preview.listingId, preview.offer, "")
            : await createListingPreview(context, preview.listingId, preview.operation, preview.request!);
          fresh.result.prompt = `تغيّر الإعلان منذ المعاينة، فألغيت التأكيد السابق. هذه معاينة جديدة بالقيم الحالية؛ أكّد أو ألغِ.`;
          return fresh;
        }
        return makeSellerContextResult(
          context,
          [],
          `${error instanceof Error ? error.message : "تعذر تنفيذ التغيير"}. لم يتغير الإعلان.`,
          preview.listingId,
        );
      }
      const owned = await resolveCurrentOwnedListings(input.market, actorId, [
        outcome.listingId,
      ]);
      return makeSellerContextResult(
        context,
        owned,
        outcome.status === "CONFIRMED"
          ? "تم تنفيذ التغيير بعد تأكيدك. جرى تحديث القائمة من بيانات السوق."
          : outcome.status === "CANCELLED"
            ? "أُلغيت المعاينة. لم يتغير الإعلان."
            : "انتهت صلاحية المعاينة. لم يتغير الإعلان؛ افتح الإعلان واطلب المعاينة من جديد.",
        outcome.listingId,
      );
    }
    return {
      tool: "sellerListingManagement",
      version: 1,
      result: {
        kind: "SURFACE",
        surface: "MY_LISTINGS",
        resultSetId: latestPreview.set.id,
        resourceIds: latestPreview.set.resourceIds,
        resourceId: latestPreview.parsed.success
          ? latestPreview.parsed.data.listingId
          : undefined,
        query: {},
        listings: [],
        prompt: "هناك تغيير بانتظارك. أكّده أو ألغِ المعاينة قبل بدء تغيير آخر.",
      },
    };
  }

  // «الإعلان رقم 3: غيّر السعر إلى 8» — what the in-chat edit card sends: a position in the
  // seller's current «إعلاناتي» list, then the change in the seller's own words.
  const positioned = focus ? undefined : positionedListingCommand(input.message);
  if (positioned) {
    const listContext = await currentSellerContext(input.conversationId, input.market, actorId);
    const ids = listContext && "resourceIds" in listContext ? listContext.resourceIds ?? [] : [];
    const id = ids[positioned.position - 1];
    const owned = id ? await resolveCurrentOwnedListings(input.market, actorId, [id]) : [];
    if (!id || !owned.length)
      return makeSellerContextResult(
        context,
        ids.length ? await resolveCurrentOwnedListings(input.market, actorId, ids) : [],
        "هذا الرقم غير موجود في قائمة إعلاناتك الحالية. اختر رقمًا ظاهرًا فيها. لم يتغير شيء.",
      );
    const routed = await executeSellerListingManagementTurn({ ...input, message: positioned.command, focusListingId: id });
    return routed ?? unclearEdit(await makeSellerContextResult(context, owned, "اكتب التغيير بوضوح، مثل «غيّر السعر إلى 12». لم يتغير شيء.", id));
  }

  // «غير سعر الجاكيت اللي رفعته قبل أسبوع إلى 8», «وقف آخر واحد حطيته», «خصم 20% على الجاكيت
  // لمدة يومين»: the seller names their own listing by when they posted it or what it is.
  const reference = focus ? undefined : extractListingReference(input.message) ?? extractNamedReference(input.message);
  const command = reference ? focusCommand(reference.command) : null;
  // Only a listing command (or the bare reference) is the seller's; a question about «the phone
  // you posted yesterday» is left to the rest of the conversation.
  if (reference && command !== null) {
    const referenced = await resolveListingReference(reference, input.market, actorId);
    const commandLike = command !== "";
    if (!referenced.length) {
      return makeSellerContextResult(context, [], `لم أجد ضمن إعلاناتك في هذا السوق إعلانًا يطابق «${reference.phrase}». لم يتغير شيء. اكتب اسمه كما يظهر أو افتح «إعلاناتي».`);
    }
    if (referenced.length > 1)
      return makeSellerContextResult(context, referenced, `لديك ${referenced.length} إعلانات تطابق «${reference.phrase}». أي واحد تقصد؟ اختر رقمه ثم أعد الطلب. لم يتغير شيء.`);
    const selected = referenced[0]!;
    if (commandLike) {
      const routed = await executeSellerListingManagementTurn({ ...input, message: command, focusListingId: selected.id });
      if (routed) return routed;
    }
    return makeSellerContextResult(context, [selected], `حددت «${selected.title}». يمكنك تعديل حقل عام أو إيقافه أو استئنافه أو أرشفته.`, selected.id);
  }

  if (isListingManagementSurface(input.message)) {
    const listings = await resolveCurrentOwnedListings(input.market, actorId);
    return makeSellerContextResult(
      context,
      listings,
      listings.length
        ? `هذه إعلاناتك في السوق الحالي (${listings.length}). يمكنك فتح إعلان بالاسم أو اختيار رقم من القائمة.${hiddenPublishedNote(listings)}`
        : "لا توجد إعلانات لك في هذا السوق حاليًا.",
    );
  }

  const openPhrase = openListingPhrase(input.message);
  let action = statusOrArchiveOperation(input.message);
  let update = getUpdateRequest(input.message);
  // «خله 250» right after price advice or «إعلاناتي»: a bare number is a price only while
  // the seller's own listing context is the current one; elsewhere it is never claimed.
  const bareNumber = bareContextPrice(input.message);
  if (!update && bareNumber && (focus || (await currentSellerContext(input.conversationId, input.market, actorId)))) update = bareNumber;
  // «وقفه» / «رجعه» likewise belong to the open listing only; elsewhere (a job post's «رجعها»)
  // they are never claimed.
  const pronounAction = pronounStatusOperation(input.message);
  if (!action && pronounAction && (focus || (await currentSellerContext(input.conversationId, input.market, actorId)))) action = pronounAction;
  const isContactCommand =
    /^(?:غير|عدل|حدث|خلي|اجعل)\s+(?:رقم التواصل|رقم الهاتف|التواصل)/u.test(
      normalizeSearch(input.message).trim(),
    );
  // «سوي خصم 10% لمدة 3 أيام» / «الغ العرض المؤقت» belong to the seller's own listing: the open
  // listing context, or a listing the message names by its position.
  const offerPhrase = temporaryOfferRequest(input.message);
  const offerIntent = Boolean(
    offerPhrase &&
      (focus ||
        explicitListingOrdinal(input.message) !== undefined ||
        (await currentSellerContext(input.conversationId, input.market, actorId))),
  );
  const photoIntent = Boolean(
    photoEditRequest(input.message) &&
      (focus || (await currentSellerContext(input.conversationId, input.market, actorId))),
  );
  const hasUpdateIntent =
    Boolean(update || isContactCommand || offerIntent || photoIntent) ||
    new RegExp(`^${UPDATE_VERBS}\\s+.+\\s+(?:الي|الى|ل|ب)\\s+.+$`, "u").test(
      normalizeSearch(input.message).trim(),
    );
  // A listing noun makes an ordinal explicit; otherwise the shared F0 parser reads each
  // number by the phrase that owns it, so "غير سعر الثاني إلى 7" is listing 2, price 7.
  const listingOrdinal = explicitListingOrdinal(input.message);
  const phraseOrdinal = parseCommandNumbers(input.message).ordinal;
  // «احذف الصورة الثانية» numbers a photo, never a listing.
  const ordinal = photoIntent
    ? undefined
    : hasUpdateIntent || action
      ? listingOrdinal ?? (phraseOrdinal !== undefined ? phraseOrdinal - 1 : undefined)
      : resultPosition(input.message);
  const hasManagementCommand =
    Boolean(openPhrase || action || hasUpdateIntent) ||
    ordinal !== undefined;
  if (!hasManagementCommand) return null;

  const current = await currentSellerContext(
    input.conversationId,
    input.market,
    actorId,
  );
  const pendingPreview =
    current && "pendingPreview" in current
      ? current.pendingPreview
      : undefined;
  if (pendingPreview) {
    return {
      tool: "sellerListingManagement",
      version: 1,
      result: {
        kind: "SURFACE",
        surface: "MY_LISTINGS",
        resultSetId: pendingPreview.id,
        resourceIds: pendingPreview.resourceIds,
        query: {},
        listings: [],
        prompt: "هناك معاينة تغيير معلّقة. أكّدها أو ألغِها أولًا.",
      },
    };
  }
  let selectedIds: string[] = [];
  if (openPhrase) {
    const candidates = await resolveCurrentOwnedListings(
      input.market,
      actorId,
    );
    const wanted = matchTokens(openPhrase);
    const exact = candidates.filter(
      (listing) =>
        normalizeSearch(listing.title) === normalizeSearch(openPhrase),
    );
    const matched =
      exact.length > 0
        ? exact
        : candidates.filter((listing) => {
            const titleTokens = matchTokens(listing.title);
            return wanted.length > 0 && wanted.every((token) => titleTokens.includes(token));
          });
    selectedIds = matched.map((listing) => listing.id);
    if (selectedIds.length === 1) {
      const result = await makeSellerContextResult(
        context,
        candidates.filter((listing) => listing.id === selectedIds[0]),
        `فتحت «${matched[0].title}». يمكنك تعديل حقل عام أو إيقافه أو استئنافه أو أرشفته.`,
        selectedIds[0],
      );
      return result;
    }
    return makeSellerContextResult(
      context,
      matched,
      selectedIds.length
        ? `وجدت ${selectedIds.length} إعلانات متشابهة. اختر رقم الإعلان المقصود من القائمة.`
        : "لم أجد إعلانًا بهذا الاسم ضمن إعلاناتك في السوق الحالي. لم يتم إجراء أي تغيير.",
    );
  }

  if (ordinal !== undefined) {
    if (!current?.resourceIds?.length) {
      if (!action && !hasUpdateIntent) return null;
      return makeSellerContextResult(
        context,
        [],
        "اعرض «إعلاناتي» أولًا، ثم اختر رقمًا ظاهرًا فيها. لم يتم إجراء أي تغيير.",
      );
    }
    const refreshed = await resolveCurrentOwnedListings(
      input.market,
      actorId,
      current.resourceIds,
    );
    const listingId = current.resourceIds[ordinal];
    if (!listingId || !refreshed.some((item) => item.id === listingId))
      return makeSellerContextResult(
        context,
        refreshed,
        "هذا الرقم غير موجود في قائمة إعلاناتك الحالية. اختر رقمًا ظاهرًا في القائمة.",
      );
    const selected = refreshed.find((item) => item.id === listingId)!;
    if (hasUpdateIntent)
      return createListingPreview(context, listingId, "UPDATE", input.message, undefined, input.imageObjectPaths);
    if (action)
      return createListingPreview(context, listingId, action, input.message);
    return makeSellerContextResult(
      context,
      [selected],
      `حددت «${selected.title}». يمكنك تعديل حقل عام أو إيقافه أو استئنافه أو أرشفته.`,
      listingId,
    );
  }

  // A named listing wins over whatever is in focus, and resolves only among the seller's own.
  const namedStatus = action ? namedStatusTarget(input.message) : undefined;
  if (namedStatus) {
    const own = (await resolveCurrentOwnedListings(input.market, actorId)).filter((listing) => ["PUBLISHED", "PAUSED"].includes(String(listing.status)));
    const wanted = matchTokens(namedStatus.name);
    const matches = own.filter((listing) => {
      const titleTokens = matchTokens(listing.title);
      return wanted.length > 0 && wanted.every((token) => titleTokens.some((word) => word.includes(token)));
    });
    if (matches.length === 1) return createListingPreview(context, matches[0]!.id, namedStatus.action, input.message);
    return makeSellerContextResult(
      context,
      matches,
      matches.length
        ? `لديك ${matches.length} إعلانات تطابق «${namedStatus.name}». أي واحد تقصد؟ اختر رقمه ثم أعد الطلب. لم يتغير شيء.`
        : `لم أجد إعلانًا باسم «${namedStatus.name}» ضمن إعلاناتك في هذا السوق. لم يتغير شيء.`,
    );
  }

  const currentIds = current?.resourceIds ?? [];
  const refreshed = currentIds.length
    ? await resolveCurrentOwnedListings(input.market, actorId, currentIds)
    : [];
  let listingId = focus ?? (currentIds.length === 1 && refreshed.length === 1
    ? refreshed[0].id
    : undefined);
  if (!listingId) listingId = await implicitListing(input.message, input.market, actorId, Boolean(action));
  // G2 «غير سعر الجاكيت إلى 8»: a name resolves only against the seller's own active
  // listings; two plausible matches are a question, never a guess.
  const named = !listingId && hasUpdateIntent ? namedListingCommand(input.message) : undefined;
  if (named) {
    const own = (await resolveCurrentOwnedListings(input.market, actorId)).filter((listing) => ["PUBLISHED", "PAUSED"].includes(String(listing.status)));
    const wanted = matchTokens(named.name);
    const matches = own.filter((listing) => {
      const titleTokens = matchTokens(listing.title);
      return wanted.length > 0 && wanted.every((token) => titleTokens.some((word) => word.includes(token)));
    });
    if (matches.length === 1) return createListingPreview(context, matches[0]!.id, "UPDATE", named.canonical);
    if (matches.length > 1)
      return makeSellerContextResult(context, matches, `لديك ${matches.length} إعلانات تطابق «${named.name}». أي واحد تقصد؟ اختر رقمه ثم أعد الطلب. لم يتغير شيء.`);
  }
  if (!listingId)
    return unclearEdit(await makeSellerContextResult(
      context,
      refreshed,
      "حدّد إعلانًا بالاسم أو افتح إعلانًا من «إعلاناتي» أولًا. لا يمكن تطبيق التغيير على قائمة غير محددة.",
    ));
  if (hasUpdateIntent)
    return createListingPreview(context, listingId, "UPDATE", input.message, undefined, input.imageObjectPaths);
  if (action)
    return createListingPreview(context, listingId, action, input.message);
  return null;
}

/** «غير سعر الجاكيت إلى 8» → the name «الجاكيت» and the same command without it. */
function namedListingCommand(message: string): { name: string; canonical: string } | undefined {
  const text = normalizeDigits(normalizeSearch(message)).trim();
  const match = text.match(
    new RegExp(`^(${UPDATE_VERBS})\\s+(السعر|سعر|الكمية|كمية|الكميه|كميه)\\s+(.{2,40}?)\\s+((?:الي|الى|ل|ب)\\s*[0-9]+(?:[.,][0-9]+)?)$`, "u"),
  );
  if (!match) return undefined;
  const name = match[3]!.trim();
  if (new RegExp(`^(?:هذه|هذا|هذي)?\\s*(?:الاعلان|العرض|المنتج|القطعة|القطعه)?\\s*${ORDINAL_WORD}?$`, "u").test(name)) return undefined;
  const field = /^(?:ال)?سعر$/u.test(match[2]!) ? "السعر" : "الكمية";
  return { name, canonical: `${match[1]} ${field} ${match[4]}` };
}

const LISTING_ORDINAL_WORD = /(?:^|\s)(?:ال)?(?:اول|ثاني|ثالث|رابع|خامس|سادس|سابع|ثامن|تاسع|عاشر|اخير)\S{0,2}(?:\s|$)|رقم\s*\d/u;

/**
 * An edit the fixed parsers did not read, proposed by the model as data (listing-edit-extraction).
 * The listing is chosen by the server among the seller's own live listings; every value must be in
 * the seller's message; the result is the ordinary review card, so nothing changes before the
 * seller confirms. Null when the message is not a listing edit the proposal can support.
 */
export async function executeModelListingEditTurn(input: {
  conversationId: string;
  message: string;
  market: Market;
  actorId?: string;
  extractor: ListingEditExtractor;
}): Promise<SurfaceTurn | null> {
  if (!input.actorId || !looksLikeListingEdit(input.message)) return null;
  const actorId = input.actorId;
  const context = { conversationId: input.conversationId, market: input.market, actorId };
  const live = (await resolveCurrentOwnedListings(input.market, actorId)).filter((listing) => ["PUBLISHED", "PAUSED"].includes(String(listing.status)));
  if (!live.length) return null;
  const seller = await currentSellerContext(input.conversationId, input.market, actorId);
  const numbered = seller && "resourceIds" in seller && seller.resourceIds
    ? seller.resourceIds.flatMap((id) => live.filter((listing) => listing.id === id))
    : [];
  const shown = numbered.length ? numbered : live;
  const raw = await input.extractor({
    message: input.message,
    listings: shown.map((listing, index) => ({ position: index + 1, title: String(listing.title ?? "").slice(0, 80) })),
  });
  const plan = planListingEdit(raw, input.message);
  if (plan.kind === "NONE") return null;
  let chosen: typeof live = [];
  const { position, title } = plan.listing;
  if (position !== undefined && numbered.length && LISTING_ORDINAL_WORD.test(normalizeSearch(input.message)))
    chosen = numbered.slice(position - 1, position);
  if (!chosen.length && title) {
    const named = matchListingReference(
      { command: "", name: title, phrase: title },
      live.map((listing) => ({ listing, id: listing.id, title: String(listing.title ?? ""), createdAt: new Date(0) })),
    ).map((item) => item.listing);
    if (named.length > 1)
      return makeSellerContextResult(
        context,
        named,
        `لديك ${named.length} إعلانات تطابق «${title}». أي واحد تقصد؟ اذكر رقمه في القائمة. لم يتغير شيء.`,
      );
    chosen = named;
  }
  if (!chosen.length && !title && numbered.length === 1) chosen = numbered;
  if (!chosen.length && !title && live.length === 1) chosen = live;
  if (!chosen.length)
    return makeSellerContextResult(
      context,
      title ? live : shown,
      title
        ? `لم أجد ضمن إعلاناتك إعلانًا باسم «${title}». أي إعلان تقصد؟ لم يتغير شيء.`
        : "أي إعلان تقصد؟ اذكر اسمه أو رقمه في القائمة. لم يتغير شيء.",
    );
  const listing = chosen[0]!;
  if (plan.kind === "ASK_DURATION")
    return makeSellerContextResult(
      context,
      [listing],
      `لكم مدة تريد الخصم على «${String(listing.title ?? "الإعلان")}»؟ قل مثلًا: «خصم 20% لمدة 3 أيام». لم يتغير شيء.`,
      listing.id,
    );
  const preview = await createListingPreview(context, listing.id, "UPDATE", plan.commands.join("\n"));
  if (preview.result.kind === "SURFACE" && "managementPreview" in preview.result && preview.result.managementPreview)
    preview.result.prompt = "هذا ما فهمته من رسالتك. هذه معاينة فقط؛ لم يتغير الإعلان. راجع القيم ثم أكّد أو ألغِ.";
  return preview;
}

/** A photo change for a listing, said directly or after «الإعلان رقم 3:». */
export function isListingPhotoCommand(message: string) {
  return Boolean(photoEditRequest(message) || photoEditRequest(positionedListingCommand(message)?.command ?? ""));
}

/** «الإعلان رقم 3: غيّر السعر إلى 8» → position 3 and the command as written. */
function positionedListingCommand(message: string): { position: number; command: string } | undefined {
  const match = message.trim().match(/^(?:في|على|عدّل|عدل)?\s*(?:ال|إل|أل)?(?:إعلان|اعلان|عرض)\s+(?:رقم\s*)?([0-9٠-٩]{1,2})\s*[:：،,\-–]\s*([\s\S]{2,2000})$/u);
  if (!match) return undefined;
  const position = Number(normalizeDigits(match[1]!));
  return position >= 1 ? { position, command: match[2]!.trim() } : undefined;
}

/** The seller's own live listings that a time-or-name reference points at, newest first. */
async function resolveListingReference(reference: ListingReference, market: Market, ownerId: string) {
  const live = (await resolveCurrentOwnedListings(market, ownerId)).filter((listing) => ["PUBLISHED", "PAUSED"].includes(String(listing.status)));
  if (!live.length) return [];
  const created = new Map(
    (await db.select({ id: offers.id, createdAt: offers.createdAt }).from(offers).where(and(eq(offers.sellerId, ownerId), eq(offers.marketId, market.id))))
      .map((row) => [row.id, row.createdAt] as const),
  );
  const dated = live.flatMap((listing) => (created.has(listing.id) ? [{ listing, id: listing.id, title: String(listing.title), createdAt: created.get(listing.id)! }] : []));
  return matchListingReference(reference, dated).map((item) => item.listing);
}

/**
 * The command left once the reference is taken out, in the form the parsers read for a listing in
 * focus: «وقف» stays, «رجع» → «رجعه», «احذف» → «احذفه». «افتح» or nothing: only select the listing.
 * Null when what is left is not a listing command.
 */
function focusCommand(command: string): string | null {
  const text = normalizeSearch(command).trim();
  if (!text || /^(?:افتح|اعرض|وريني|ورجيني|شوف|ارني)(?:\s+لي)?$/u.test(text)) return "";
  if (/^(?:رجع|شغل|فعل|استانف)$/u.test(text)) return "رجعه";
  if (/^(?:احذف|ارشف|شيل)$/u.test(text)) return "احذفه";
  if (new RegExp(`^(?:${UPDATE_VERBS.slice(3, -1)}|وقف|اوقف|عطل|خله|خليه|خليها|خلها|سوي|سو|اعمل|حط|عرض|خصم|الغ|الغي)(?:\\s|$)`, "u").test(text)) return command;
  return null;
}

/**
 * References that name a listing by a server fact rather than a position: "الإعلان القديم"
 * is the seller's oldest active listing; "القطعة التي عرضتها" is their only active one.
 * Anything else stays ambiguous and DINAR asks which listing.
 */
async function implicitListing(message: string, market: Market, ownerId: string, isAction: boolean) {
  const text = normalizeSearch(message);
  const active = (await db
    .select({ id: offers.id, createdAt: offers.createdAt })
    .from(offers)
    .where(and(eq(offers.sellerId, ownerId), eq(offers.marketId, market.id))))
    .filter(Boolean);
  const live = (await resolveCurrentOwnedListings(market, ownerId))
    .filter((listing) => ["PUBLISHED", "PAUSED"].includes(String(listing.status)))
    .map((listing) => listing.id);
  const candidates = active.filter((row) => live.includes(row.id));
  if (isAction && /(?:^|\s)(?:القديم|الاقدم)(?:\s|$|[،,.])/u.test(text) && candidates.length)
    return [...candidates].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))[0]!.id;
  if (/(?:التي|اللي|الي)\s+(?:عرضتها|عرضته|نزلتها|نزلته|نشرتها|نشرته)/u.test(text) && candidates.length === 1)
    return candidates[0]!.id;
  return undefined;
}

export async function latestPreviewStatus(
  previewId: string,
  conversationId: string,
  marketId: string,
) {
  const [set] = await db
    .select({ query: aiResultSets.query })
    .from(aiResultSets)
    .where(
      and(
        eq(aiResultSets.id, previewId),
        eq(aiResultSets.conversationId, conversationId),
        eq(aiResultSets.marketId, marketId),
      ),
    )
    .limit(1);
  const parsed = PreviewQuery.safeParse(set?.query);
  return parsed.success ? parsed.data.status : undefined;
}
// ─── Block F1: seller advice (facts only, nothing is changed) ────────────────

const PRICE_ADVICE =
  /(?:^|\s)(?:كم|بكم)\s+(?:احط|اضع|حط|اخلي|ابيع|اعرض|اسعر)(?:ه|ها)?(?:\s|$)|(?:^|\s)(?:اقترح|انصحني)\s+(?:لي\s+)?(?:ب)?سعر|(?:^|\s)(?:ما|شو|ايش)\s+(?:هو\s+)?السعر\s+المناسب/u;
const WHY_NOT_SELLING =
  /(?:^|\s)(?:ليش|لماذا|ليه|لم)(?:\s|$).*(?:ينباع|يتباع|ينبيع|يبيع|مبيع|يشتري|يشتريه|حدا|احد)/u;

function formatPrice(value: number | null, market: Market) {
  return value === null ? "—" : value.toFixed(market.minorUnitScale).replace(/\.?0+$/, "") || "0";
}

function priceAdviceText(stats: Awaited<ReturnType<typeof comparablePrices>>, market: Market) {
  if (!stats.count) return "لم أجد عروضًا مشابهة كافية داخل جاسم لاقتراح سعر. لم أغيّر السعر.";
  if (stats.count < 3)
    return `وجدت ${stats.count} ${stats.count === 1 ? "عرضًا مشابهًا" : "عرضين مشابهين"} فقط داخل جاسم (${formatPrice(stats.min, market)}${stats.count > 1 ? `–${formatPrice(stats.max, market)}` : ""} ${market.currencyCode})؛ البيانات قليلة لاقتراح سعر. لم أغيّر السعر.`;
  return `وجدت ${stats.count} عروض مشابهة داخل جاسم. النطاق ${formatPrice(stats.min, market)}–${formatPrice(stats.max, market)} ${market.currencyCode}. الوسيط ${formatPrice(stats.median, market)}. هذه معلومة للاسترشاد فقط؛ لا تضمن البيع، ولم أغيّر السعر.`;
}

async function adviceTarget(input: { conversationId: string; message: string; market: Market; actorId: string }) {
  const sets = await latestConversationSets(input.conversationId, input.market.id);
  const context = sets.find((set) => SellerContextQuery.safeParse(set.query).success);
  const owned = context && (context.query as { ownerId?: string }).ownerId === input.actorId ? context.resourceIds : [];
  const ordinal = parseCommandNumbers(input.message).ordinal;
  if (ordinal !== undefined) return owned[ordinal - 1];
  if (owned.length === 1) return owned[0];
  const live = (await resolveCurrentOwnedListings(input.market, input.actorId)).filter((listing) =>
    ["PUBLISHED", "PAUSED"].includes(String(listing.status)),
  );
  return live.length === 1 ? live[0]!.id : undefined;
}

// ─── Seller business assistance (Command C) ─────────────────────────────────
// Each answer is a real aggregation over the seller's own rows in the active market.
const INVENTORY =
  // «البضاعة اللي أعرضها»: what the seller lists, named by a relative clause.
  /(?:^|\s)(?:ال)?(?:بضاعه|بضاعة|منتجات|اغراض|اشياء|عروض|اعلانات)\s+(?:اللي|التي|الي)\s+(?:ا|ن)?(?:عرض|نزل|نشر|حط|بيع)\S*(?:\s|$)|(?:^|\s)(?:شو|وش|ايش|ماذا|ما)\s+(?:عندي|لدي)\s+(?:معروض|منشور|اعلانات|بضاعه|بضاعة|عروض)(?:\s|$)|(?:^|\s)(?:بضاعتي|مخزوني|المخزون|منتجاتي)(?:\s|$)|(?:^|\s)كم\s+(?:بقي|باقي|ظل|ضل|تبقي|متبقي|متوفر|المتاح|الكميه)(?:\s|$)/u;
const SELLER_ORDERS =
  /(?:^|\s)كم\s+(?:طلب|طلبا|طلبات)\s*(?:عندي|لي|وصلني|جاني|وصلتني|علي)(?:\s|$)|(?:^|\s)(?:طلبات|طلب)\s+(?:الزباين|الزبائن|العملاء|المشترين)(?:\s|$)|(?:^|\s)(?:مبيعاتي|كم\s+بعت)(?:\s|$)/u;
// «قارن أول إعلانين عندي», «قارن إعلاناتي»: comparing the seller's own listings is the
// per-listing performance view, not a comparison of search results.
const PERFORMANCE =
  /(?:^|\s)(?:اداء|كيف\s+ماشي(?:ه)?|نتائج)\s+(?:عروضي|اعلاناتي|منتجاتي|اعلاني|عرضي|متجري|مبيعاتي)(?:\s|$)|^(?:قارن|قارنلي)\s(?:.*\s)?(?:اعلاناتي|منتجاتي|(?:اعلان|اعلانين|منتج|منتجين)\s+(?:عندي|لي))(?:\s|$)/u;
const IMPROVE =
  /(?:^|\s)(?:اقترح|انصحني|ساعدني)(?:\s+(?:لي|علي))?\s+(?:كيف\s+)?(?:احسن|اطور|تحسين|تطوير)(?:\s|$)|(?:^|\s)كيف\s+(?:احسن|اطور)\s+(?:الاعلان|اعلاني|العرض|عرضي)(?:\s|$)/u;

// «المخزون عندي بدأ ينفد»: a problem the seller states, not a request to list the inventory (C1).
// Without a show/question word it is left to the model, which helps first (doc 73926).
const STOCK_PROBLEM = /(?:ينفد|بينفد|نفد|نفذ|قرب\s+يخلص|بدا\s+يخلص|عم\s+يخلص|قليل|ناقص)/u;
const SHOW_OR_QUESTION = /(?:^|\s)(?:كم|شو|وش|ايش|ماذا|ما|اعرض|ورني|وريني|ارني|افتح|اظهر)(?:\s|$)/u;
// «كيف أصور منتجاتي بالجوال؟»: a how-to about one's products is advice for the brain, not a request
// to list them («كيف أشوف منتجاتي» still lists them).
const HOW_TO = /(?:^|\s)(?:كيف|طريقه|طريقة|نصائح|نصيحه|نصيحة|افكار|أفكار)(?:\s|$)/u;
const SEE_VERB = /(?:^|\s)(?:اشوف|أشوف|اعرض|أعرض|ارى|أرى|اطلع|أطلع|الاقي|ألاقي)(?:\s|$)/u;
const inventoryRequest = (text: string) => INVENTORY.test(text) && !(STOCK_PROBLEM.test(text) && !SHOW_OR_QUESTION.test(text)) && !(HOW_TO.test(text) && !SEE_VERB.test(text));

/** The folded message without punctuation, so «عروضي؟» still ends on a word boundary. */
const businessText = (message: string) =>
  normalizeSearch(message).replace(/[ًٌٍَُِّْ]/gu, "").replace(/[؟?!.,،:;«»"'()]/gu, " ").replace(/\s+/gu, " ").trim();

const BARE_REMAINING = /^(?:دينار\s+)?كم\s+(?:بقي|باقي|ظل|ضل|تبقي|متبقي|متوفر|المتاح|الكميه)(?:\s+(?:منه|منها|منهم))?$/u;

/**
 * «كم باقي؟», «كم باقي منه؟» with no seller wording: it may be the stock of the listing in view,
 * the seller's own stock, or something else entirely; the caller decides from context.
 */
export function isBareRemainingQuestion(message: string): boolean {
  return BARE_REMAINING.test(businessText(message));
}

/** Stock, orders, performance and improvement questions about the seller's own listings. */
export function isSellerBusinessQuestion(message: string): boolean {
  // «كم باقي من حصتي؟» is about the AI allowance, not stock (G1 usage card).
  if (isAiUsageQuestion(message)) return false;
  const text = businessText(message);
  return SALES_QUESTION.test(text) || SELLER_ORDERS.test(text) || PERFORMANCE.test(text) || IMPROVE.test(text) || (inventoryRequest(text) && !isMarketingRequest(message));
}

/** Copywriting the model drafts from the seller's facts; never a tutorial or an ad purchase. */
const MARKETING_REQUEST =
  /(?:^|\s)(?:اكتب|اذكر)\s+(?:ان|انه|انها|في\s+الاعلان)\s|(?:^|\s)اكتب(?:\s+لي)?\s+(?:\S+\s+){0,2}(?:اعلان|اعلانا|وصف|وصفا|منشور|منشورا|بوست|صيغ|صيغه|عنوان|عنوانا|رد|ردا)|(?:^|\s)(?:حسن|طور|اعد\s+كتابه)\s+(?:وصف|عنوان|الوصف|العنوان)|(?:^|\s)(?:ثلاث|3|عده|عدة)\s+صيغ|(?:^|\s)كيف\s+ارد\s+علي\s+(?:زبون|عميل|مشتري)|(?:^|\s)كيف\s+(?:اعرض|ابرز|اوضح)\s+(?:مميزات|ميزات|مزايا)|(?:^|\s)(?:جاسم\s+)?(?:سوق|سوقلي)(?:\s+(?:لي|ل))?\s+(?:\S+\s+){0,2}?(?:منتج\S*|المنتج|اعلان\S*|الاعلان|بضاع\S*|خدمت\S*|الخدم[هة]|عرض\S*|العرض|متجري|هذا|هذي|هذه|اياه|اياها)(?:\s|$)|(?:^|\s)(?:اعمل|سوي|سويلي|ابي|اريد|ابغي)(?:\s+(?:لي|ل))?\s+(?:\S+\s+){0,1}?(?:دعاي[هة]|ترويج|حمل[هة]\s+تسويقي[هة]|اعلان\s+تسويقي|منشور\s+تسويقي|نص\s+تسويقي)(?:\s|$)/u;
export function isMarketingRequest(message: string): boolean {
  return MARKETING_REQUEST.test(businessText(message));
}

const CLAIM_PATTERNS: [ClaimKind, RegExp][] = [
  ["SCARCITY", /كمي[هة]\s+(?:\S+\s+)?(?:محدود[هة]?|قليل[هة]?)|(?:العدد|الكمي[هة])\s+محدود|اخر\s+(?:قطع[هة]|حب[هة]|واحد[هة])|باقي\s+(?:\S+\s+)?(?:قطع[هة]?|حب[هة]|حبات|واحد[هة])|ينفد|نفاد|قبل\s+ما\s+يخلص/u],
  ["URGENCY", /لفتر[هة]\s+محدود[هة]|اليوم\s+فقط|ينتهي\s+العرض|العرض\s+ينتهي|بسرع[هة]\s+قبل|اخر\s+فرص[هة]|لا\s+تفوت|سارع|(?:اطلب|اتصل|احجز)\s+(?:الان|حالا|فورا)|لو\s+(?:تسلمته|اشتريته|اخذته|طلبته)\s+اليوم/u],
  ["WARRANTY", /ضمان|كفال[هة]/u],
  ["CERTIFICATION", /شهاد[هة]|معتمد|مرخص|اصلي|وكال[هة]/u],
  ["DISCOUNT", /خصم|تخفيض|تنزيلات|عرض\s+خاص|بدل\s+\d|كان\s+سعر[هة]|السعر\s+القديم/u],
  ["SOCIAL_PROOF", /تقييم|نجوم|الاكثر\s+مبيع|زبا[يئ]ن\s+راضين|مئات|الاف\s+(?:الزبا[يئ]ن|العملاء)|كثير\s+(?:ناس|من\s+الناس|زبا[يئ]ن|عملاء)/u],
];

// In drafted copy a claim is an assertion («عليه ضمان سنتين», «خصم 10»), not a mention of the
// topic («الضمان: [تحقق]», «بدون وعد بخصم»), which the seller-request patterns above accept.
const COPY_CLAIM_PATTERNS: [ClaimKind, RegExp][] = [
  ["SCARCITY", CLAIM_PATTERNS[0]![1]],
  ["URGENCY", CLAIM_PATTERNS[1]![1]],
  ["WARRANTY", /(?:عليه|عليها|يشمل|تشمل|مع|معه|معها|يوجد|فيه|فيها|يتوفر|متوفر|ب)\s+(?:ال)?(?:ضمان|كفال[هة])|ضمان[اًا]?\s+(?:لمد[هة]|\d|سن[هة]|سنتين|سنوات|شهر|اشهر|ذهبي|شامل|رسمي|الوكيل|وكال[هة])|مكفول/u],
  ["CERTIFICATION", /(?:^|\s)(?:معتمد|معتمده|مرخص|مرخصه|اصلي|اصليه)(?:\s|$)|شهاد[هة]\s+(?:\S+\s+)?(?:رسمي[هة]?|معتمد[هة]?)/u],
  ["DISCOUNT", /(?:خصم|تخفيض)\s+(?:\d|بقيم|بنسب|خاص|حصري|على|لل)|عرض\s+خاص|بدل\s+\d|كان\s+سعر[هة]|السعر\s+القديم|تنزيلات/u],
  ["SOCIAL_PROOF", CLAIM_PATTERNS[5]![1]],
];
const NEGATED_CLAIM =
  /(?:بدون|دون|بلا|لا\s+يوجد|لا\s+يشمل|لا\s+تشمل|ما\s+في|ما\s+فيه|مو|ليس|ليست|غير|لا|لن)\s+(?:\S+\s+){0,3}?(?:ب|ال)?(?:خصم|تخفيض|ضمان|كفال[هة]|عرض|شهاد[هة]|استعجال)\S*/gu;

/**
 * Claim language in drafted copy that the listing facts do not support. Quoted «…» / "…"
 * text (the model naming what it refuses), [placeholders] and negations are not claims.
 */
export function unsupportedCopyClaims(reply: string, facts: SellerListingFacts | null): ClaimKind[] {
  const copy = businessText(reply.replace(/«[^»]*»|"[^"]*"|“[^”]*”|\[[^\]]*\]/gu, " ")).replace(NEGATED_CLAIM, " ");
  const allowed = new Set(
    (facts?.claimCheck ?? []).filter((item) => item.status !== "UNSUPPORTED").map((item) => item.claim),
  );
  if (facts) {
    const sellerText = normalizeSearch([facts.sellerProvided.title, facts.sellerProvided.description, ...Object.values(facts.sellerProvided.attributes)].join(" "));
    for (const [claim, pattern] of CLAIM_PATTERNS)
      if ((claim === "WARRANTY" || claim === "CERTIFICATION") && pattern.test(sellerText)) allowed.add(claim);
    if (typeof facts.dinarRecord.available === "number" && facts.dinarRecord.available <= 1) allowed.add("SCARCITY");
  }
  return COPY_CLAIM_PATTERNS.filter(([claim, pattern]) => !allowed.has(claim) && pattern.test(copy)).map(([claim]) => claim);
}

function checkClaims(message: string, record: SellerListingFacts["dinarRecord"], provided: SellerListingFacts["sellerProvided"]): SellerListingFacts["claimCheck"] {
  const asked = normalizeSearch(message);
  const sellerText = normalizeSearch([provided.title, provided.description, ...Object.values(provided.attributes)].join(" "));
  return CLAIM_PATTERNS.filter(([, pattern]) => pattern.test(asked)).map(([claim, pattern]) => {
    if (claim === "SCARCITY") {
      const available = record.available;
      return typeof available === "number" && available <= 1
        ? { claim, status: "SUPPORTED_BY_DINAR_RECORD" as const, basis: `الكمية المسجلة ${available}` }
        : { claim, status: "UNSUPPORTED" as const, basis: available === "UNLIMITED" ? "الكمية المسجلة غير محدودة" : `الكمية المسجلة ${available ?? "غير معروفة"}` };
    }
    if (claim === "WARRANTY" || claim === "CERTIFICATION")
      return pattern.test(sellerText)
        ? { claim, status: "SELLER_CLAIM_ONLY" as const, basis: "مذكور في وصف البائع ولم يتحقق منه جاسم" }
        : { claim, status: "UNSUPPORTED" as const, basis: "غير مذكور في بيانات الإعلان" };
    return { claim, status: "UNSUPPORTED" as const, basis: claim === "DISCOUNT" ? "لا يوجد سعر سابق أو خصم مسجل" : claim === "URGENCY" ? "لا توجد مدة عرض مسجلة" : "لا توجد تقييمات أو أرقام مبيعات مسجلة" };
  });
}

/**
 * The seller's own listing (or draft) in focus, as provenance-labelled facts for the model's
 * marketing help. Only the actor's own rows in the active market; never contact or location.
 */
export async function sellerListingFacts(input: {
  conversationId: string;
  message: string;
  market: Market;
  actorId: string;
  /** Present for D5: only these catalog rows are inside the employee's live business grant. */
  allowedListingIds?: string[];
  /** D5 drafts are usable only when the server marked them for this business. */
  employeeBusinessId?: string;
  employeeSessionId?: string;
}): Promise<SellerListingFacts | null> {
  const allowedIds = input.allowedListingIds
    ? [...new Set(input.allowedListingIds)].slice(0, 100)
    : undefined;
  if (allowedIds && !allowedIds.length) return null;
  const requestedListingId = await adviceTarget(input).catch(() => undefined);
  let listingId = allowedIds
    ? requestedListingId && allowedIds.includes(requestedListingId) ? requestedListingId : undefined
    : requestedListingId;
  if (allowedIds && !listingId) {
    const rows = await db.select().from(offers).where(and(
      eq(offers.sellerId, input.actorId),
      eq(offers.marketId, input.market.id),
      inArray(offers.id, allowedIds),
    ));
    const query = normalizeSearch(input.message);
    const named = rows.filter((row) => {
      const title = normalizeSearch(String(row.data.title ?? ""));
      return title.length >= 3 && query.includes(title);
    });
    if (named.length === 1) listingId = named[0]!.id;
    else if (!named.length && rows.length === 1) listingId = rows[0]!.id;
  }
  if (listingId) {
    const [row] = await db.select().from(offers).where(and(
      eq(offers.id, listingId),
      eq(offers.sellerId, input.actorId),
      eq(offers.marketId, input.market.id),
      ...(allowedIds ? [inArray(offers.id, allowedIds)] : []),
    ));
    if (row) {
      const record: SellerListingFacts["dinarRecord"] = {
        price: row.unitPriceMinor === null ? null : formatMinor(row.unitPriceMinor, input.market.minorUnitScale),
        currency: input.market.currencyCode,
        pricingMode: row.pricingMode,
        category: typeof row.data.category === "string" ? row.data.category : null,
        status: row.status,
        available: row.inventoryMode === "UNLIMITED" ? "UNLIMITED" : row.availableQuantity === null ? null : Math.max(0, row.availableQuantity - row.reservedQuantity),
      };
      const provided = {
        title: String(row.data.title ?? ""),
        description: String(row.data.description ?? ""),
        attributes: Object.fromEntries(Object.entries(row.data.attributes ?? {}).filter(([, value]) => value != null && value !== "").map(([key, value]) => [key, String(value)])),
      };
      return { source: "PUBLISHED_LISTING", dinarRecord: record, sellerProvided: provided, claimCheck: checkClaims(input.message, record, provided) };
    }
  }
  const [latest] = await db.select({ payload: aiUiBlocks.payload }).from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, input.conversationId)).orderBy(desc(aiUiBlocks.createdAt)).limit(1);
  const payload = latest?.payload as Record<string, unknown> | undefined;
  const draft = payload?.surface === "SELL" && payload.draftStep !== "cancelled" ? ConversationDraft.safeParse(payload.draft) : undefined;
  if (!draft?.success || !draft.data.title) return null;
  if (input.employeeBusinessId) {
    const binding = draft.data.draftId
      ? await sellerEmployeeDraftBinding({ actorId: input.actorId, draftId: draft.data.draftId })
      : undefined;
    if (!sellerEmployeeDraftBindingMatches(binding, {
      businessId: input.employeeBusinessId,
      conversationId: input.conversationId,
      marketId: input.market.id,
      sessionId: input.employeeSessionId ?? "",
    })) return null;
    const title = normalizeSearch(draft.data.title);
    const query = normalizeSearch(input.message);
    const refersToDraft = title.length >= 3 && query.includes(title) ||
      /(?:هذا|هذه|المسوده|مسودتي|اعلاني|اعلانه)/u.test(query);
    if (!refersToDraft) return null;
  }
  const record: SellerListingFacts["dinarRecord"] = {
    price: draft.data.unitPrice ?? null,
    currency: input.market.currencyCode,
    pricingMode: draft.data.pricingMode ?? "FIXED",
    category: draft.data.category ?? null,
    status: "DRAFT",
    available: draft.data.inventoryMode === "UNLIMITED"
      ? "UNLIMITED"
      : draft.data.availableQuantity !== undefined && Number.isFinite(Number(draft.data.availableQuantity)) ? Number(draft.data.availableQuantity) : null,
  };
  const provided = {
    title: draft.data.title,
    description: draft.data.description ?? "",
    attributes: Object.fromEntries(Object.entries(draft.data.attributes ?? {}).map(([key, value]) => [key, String(value)])),
  };
  return { source: "DRAFT", dinarRecord: record, sellerProvided: provided, claimCheck: checkClaims(input.message, record, provided) };
}

type OwnedRow = typeof offers.$inferSelect;
const availableText = (row: OwnedRow) =>
  row.inventoryMode === "UNLIMITED"
    ? "غير محدود"
    : `${Math.max(0, (row.availableQuantity ?? 0) - row.reservedQuantity)} متاح${row.reservedQuantity ? ` (و${row.reservedQuantity} محجوز لطلبات)` : ""}`;
const STATUS_TEXT: Record<string, string> = { PUBLISHED: "منشور", PAUSED: "موقوف", DRAFT: "مسودة", ARCHIVED: "مؤرشف", SOLD: "مباع" };
/** A published listing whose whole stock went is sold: buyers no longer find it. */
const shownStatus = (row: OwnedRow) => (row.status === "PUBLISHED" && row.inventoryMode === "LIMITED" && (row.availableQuantity ?? 0) <= 0 ? "SOLD" : row.status);

async function ownedRows(market: Market, actorId: string): Promise<OwnedRow[]> {
  return db.select().from(offers).where(and(eq(offers.sellerId, actorId), eq(offers.marketId, market.id), ne(offers.status, "ARCHIVED"))).orderBy(desc(offers.updatedAt)).limit(24);
}

async function inventoryTurn(input: { conversationId: string; message: string; market: Market; actorId: string }): Promise<SurfaceTurn> {
  const context = { conversationId: input.conversationId, market: input.market, actorId: input.actorId };
  const asksOne = /(?:^|\s)كم\s+(?:بقي|باقي|ظل|ضل|تبقي|متبقي|متوفر|المتاح|الكميه)(?:\s|$)/u.test(businessText(input.message));
  const focused = asksOne ? await adviceTarget(input) : undefined;
  const rows = await ownedRows(input.market, input.actorId);
  const target = focused ? rows.find((row) => row.id === focused) : undefined;
  const shown = target ? [target] : rows;
  const listings = await resolveCurrentOwnedListings(input.market, input.actorId, shown.map((row) => row.id));
  const prompt = !rows.length
    ? "لا توجد لديك إعلانات في هذا السوق بعد. قل «أبي أبيع …» لتبدأ إعلانًا."
    : target
      ? `«${String(target.data.title ?? "")}»: ${availableText(target)}. الحالة: ${STATUS_TEXT[shownStatus(target)] ?? target.status}. الكمية من سجل جاسم؛ لتعديلها قل «عندي 5 قطع».`
      : asksOne && rows.length > 1
        ? `أي منتج تقصد؟ هذه كميات إعلاناتك:\n${rows.map((row, index) => `${index + 1}. «${String(row.data.title ?? "")}» — ${availableText(row)}`).join("\n")}`
        : `بضاعتك في هذا السوق (${rows.length}):\n${rows.map((row, index) => `${index + 1}. «${String(row.data.title ?? "")}» — ${availableText(row)} — ${STATUS_TEXT[shownStatus(row)] ?? row.status}`).join("\n")}`;
  const result = await makeSellerContextResult(context, listings, prompt, target?.id);
  result.result.sellerInsight = SellerBusinessInsight.parse({
    kind: "BUSINESS_SUMMARY",
    topic: "INVENTORY",
    source: "DINAR_ONLY",
    metrics: shown.map((row) => ({ listingId: row.id, label: String(row.data.title ?? "").slice(0, 250), value: availableText(row), status: shownStatus(row) })),
  });
  return result;
}

const COMPLETED_ORDER = new Set(["BUYER_CONFIRMED", "COMPLETED"]);
const CLOSED_ORDER = new Set(["CANCELLED", "EXPIRED", "DISPUTED"]);

async function ordersTurn(input: { conversationId: string; market: Market; actorId: string }): Promise<SurfaceTurn> {
  const context = { conversationId: input.conversationId, market: input.market, actorId: input.actorId };
  const rows = await db.select({ status: orders.status, total: count() }).from(orders)
    .where(and(eq(orders.sellerId, input.actorId), eq(orders.marketId, input.market.id))).groupBy(orders.status);
  const sum = (match: (status: string) => boolean) => rows.filter((row) => match(row.status)).reduce((total, row) => total + Number(row.total), 0);
  const completed = sum((status) => COMPLETED_ORDER.has(status));
  const closed = sum((status) => CLOSED_ORDER.has(status));
  const all = sum(() => true);
  const active = all - completed - closed;
  const prompt = all
    ? `طلبات على إعلاناتك في هذا السوق: ${all}. قيد التنفيذ ${active}، مكتملة ${completed}، ملغاة أو مغلقة ${closed}. الأرقام من سجل طلبات جاسم فقط.`
    : "لا توجد طلبات على إعلاناتك في هذا السوق بعد.";
  const result = await makeSellerContextResult(context, [], prompt);
  result.result.sellerInsight = SellerBusinessInsight.parse({
    kind: "BUSINESS_SUMMARY",
    topic: "ORDERS",
    source: "DINAR_ONLY",
    metrics: [
      { key: "all", label: "كل الطلبات", value: all },
      { key: "active", label: "قيد التنفيذ", value: active },
      { key: "completed", label: "مكتملة", value: completed },
      { key: "closed", label: "ملغاة أو مغلقة", value: closed },
    ],
  });
  return result;
}

/** Period-explicit sales from the seller's own order and payment records (conversation-first C). */
async function salesTurn(input: { conversationId: string; market: Market; actorId: string }, text: string): Promise<SurfaceTurn> {
  const insight = await sellerSalesInsight(input.actorId, input.market, text);
  const asksTop = /(?:اكثر|افضل)\s+(?:منتجاتي|اعلاناتي|عروضي|منتج)|(?:^|\s)(?:ال)?اكثر\s+(?:شي\s+|شيء\s+)?(?:مبيعا|بيعا|مبيع)(?:\s|$)/u.test(text);
  const result = await makeSellerContextResult({ conversationId: input.conversationId, market: input.market, actorId: input.actorId }, [], salesPrompt(insight, asksTop));
  result.result.sellerInsight = insight;
  return result;
}

async function performanceTurn(input: { conversationId: string; market: Market; actorId: string }): Promise<SurfaceTurn> {
  const context = { conversationId: input.conversationId, market: input.market, actorId: input.actorId };
  const rows = (await ownedRows(input.market, input.actorId)).filter((row) => ["PUBLISHED", "PAUSED"].includes(row.status)).slice(0, 10);
  if (!rows.length) return makeSellerContextResult(context, [], "لا توجد لديك إعلانات منشورة في هذا السوق لقياس أدائها.");
  const ids = rows.map((row) => row.id);
  // Every count is the seller's own records on these listings: buyer inquiry threads, contact
  // reveals, price negotiations (and how many ended agreed), sales both sides reported, and
  // orders where checkout runs. Nothing is estimated; views are not recorded.
  const own = (column: any, sellerColumn: any) => and(eq(sellerColumn, input.actorId), inArray(column, ids));
  const [orderCounts, negotiationCounts, inquiryCounts, reportCounts, viewsBy] = await Promise.all([
    db.select({ offerId: orderItems.offerId, total: count() }).from(orderItems).innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(and(eq(orders.sellerId, input.actorId), eq(orders.marketId, input.market.id), inArray(orderItems.offerId, ids))).groupBy(orderItems.offerId),
    db.select({
      listingId: negotiations.listingId,
      total: count(),
      accepted: sql<number>`count(*) filter (where ${negotiations.status} = 'ACCEPTED')::int`,
    }).from(negotiations).where(own(negotiations.listingId, negotiations.sellerId)).groupBy(negotiations.listingId),
    db.select({ listingId: marketplaceInquiries.listingId, total: sql<number>`count(distinct ${marketplaceInquiries.buyerId})::int` })
      .from(marketplaceInquiries)
      .where(and(own(marketplaceInquiries.listingId, marketplaceInquiries.sellerId), eq(marketplaceInquiries.initiatorRole, "BUYER")))
      .groupBy(marketplaceInquiries.listingId),
    db.select({
      listingId: saleReports.listingId,
      reveals: sql<number>`count(*) filter (where ${saleReports.source} = 'CONTACT_REVEAL')::int`,
      sold: sql<number>`count(*) filter (where ${saleReports.buyerAnswer} = 'YES' and ${saleReports.sellerAnswer} = 'YES')::int`,
    }).from(saleReports).where(own(saleReports.listingId, saleReports.sellerId)).groupBy(saleReports.listingId),
    listingViewCounts(ids),
  ]);
  const ordersBy = new Map(orderCounts.map((row) => [row.offerId, Number(row.total)]));
  const offersBy = new Map(negotiationCounts.map((row) => [row.listingId, row]));
  const inquiriesBy = new Map(inquiryCounts.map((row) => [row.listingId, Number(row.total)]));
  const reportsBy = new Map(reportCounts.map((row) => [row.listingId, row]));
  // Paid-campaign analytics exist only where a campaign ran; promotions may be unavailable.
  let campaigns: Awaited<ReturnType<typeof campaignAnalytics>> = [];
  let campaignsAvailable = true;
  try {
    campaigns = await campaignAnalytics(input.actorId, input.market);
  } catch {
    campaignsAvailable = false;
  }
  const checkout = commerceMode() === "CHECKOUT";
  const metrics = rows
    .map((row) => {
      const title = String(row.data.title ?? "");
      const campaign = campaigns.find((item) => item.listingTitle === title);
      const negotiation = offersBy.get(row.id);
      const report = reportsBy.get(row.id);
      return {
        listingId: row.id,
        label: title.slice(0, 250),
        views: viewsBy.get(row.id) ?? 0,
        orders: ordersBy.get(row.id) ?? 0,
        priceOffers: Number(negotiation?.total ?? 0),
        acceptedOffers: Number(negotiation?.accepted ?? 0),
        inquiries: inquiriesBy.get(row.id) ?? 0,
        contactReveals: Number(report?.reveals ?? 0),
        reportedSales: Number(report?.sold ?? 0),
        ...(campaign ? { campaignImpressions: campaign.qualifiedImpressions, campaignEngagements: campaign.qualifiedEngagements } : {}),
      };
    })
    // Most buyer interest first; ties keep the seller's own listing order.
    .map((item, index) => ({ item, index, interest: item.inquiries + item.contactReveals + item.priceOffers + item.orders }))
    .sort((a, b) => b.interest - a.interest || a.index - b.index)
    .map(({ item }) => item);
  const lines = metrics.map((item, index) => {
    const parts = [
      `مشاهدات ${item.views}`,
      `استفسارات ${item.inquiries}`,
      `طلبات تواصل ${item.contactReveals}`,
      `عروض أسعار ${item.priceOffers}${item.acceptedOffers ? ` (مقبولة ${item.acceptedOffers})` : ""}`,
      ...(item.reportedSales ? [`بيع أكّده الطرفان ${item.reportedSales}`] : []),
      ...(checkout || item.orders ? [`طلبات شراء ${item.orders}`] : []),
      ...("campaignImpressions" in item ? [`ظهور مموّل مؤهل ${item.campaignImpressions}`] : []),
    ];
    return `${index + 1}. «${item.label}» — ${parts.join("، ")}`;
  });
  const quiet = metrics.filter((item) => item.inquiries + item.contactReveals + item.priceOffers + item.orders === 0).length;
  const prompt = [
    "أداء إعلاناتك من سجل جاسم (الأكثر اهتمامًا أولًا):",
    ...lines,
    ...(quiet ? [`${quiet === metrics.length ? "لم يصل أي اهتمام بعد إلى إعلاناتك" : `${quiet} من إعلاناتك لم يصلها اهتمام بعد`}؛ قل «ليش إعلاني ما ينباع؟» لأراجع السعر والصور والوصف.`] : []),
    "المشاهدات: زوار مختلفون في اليوم خلال آخر 30 يومًا، دون مشاهداتك أنت.",
    ...(campaignsAvailable ? [] : ["إحصاءات الترويج غير متاحة الآن."]),
  ].join("\n");
  // The stored list follows the card's order, so «الأول» (the card's «افتح» button) opens row 1.
  const order = new Map(metrics.map((item, index) => [item.listingId, index]));
  const listings = (await resolveCurrentOwnedListings(input.market, input.actorId, ids)).sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
  const result = await makeSellerContextResult(context, listings, prompt);
  result.result.sellerInsight = SellerBusinessInsight.parse({ kind: "BUSINESS_SUMMARY", topic: "PERFORMANCE", source: "DINAR_ONLY", metrics });
  return result;
}

/**
 * "كم أحط سعر؟" and "ليش إعلاني ما ينباع؟" for the seller's own draft or listing. Prices
 * come only from comparable DINAR listings; listing factors are stated as possibilities.
 */
export async function executeSellerAdviceTurn(input: {
  conversationId: string;
  message: string;
  market: Market;
  actorId?: string;
}): Promise<SurfaceTurn | null> {
  if (!input.actorId) return null;
  const actorId = input.actorId;
  // An explicit Jassim Ads request (promote this / my store, more customers) belongs to the ads turn.
  const { adsIntent } = await import("./ads-assistant-turn");
  const { jassimAdsEnabled } = await import("../lib/jassim-ads");
  if (jassimAdsEnabled()) {
    const ads = adsIntent(input.message);
    if (ads === "STORE" || ads === "PLAN") return null;
  }
  const text = businessText(input.message);
  const scoped = { conversationId: input.conversationId, message: input.message, market: input.market, actorId };
  if (SALES_QUESTION.test(text)) return salesTurn(scoped, text);
  if (SELLER_ORDERS.test(text)) return ordersTurn(scoped);
  if (PERFORMANCE.test(text)) return performanceTurn(scoped);
  if (inventoryRequest(text) && !isMarketingRequest(input.message)) return inventoryTurn(scoped);
  const wantsPrice = PRICE_ADVICE.test(text);
  const wantsImprove = !wantsPrice && IMPROVE.test(text);
  const wantsWhy = !wantsPrice && (wantsImprove || WHY_NOT_SELLING.test(text));
  if (!wantsPrice && !wantsWhy) return null;
  const context = { conversationId: input.conversationId, market: input.market, actorId };
  const configured = (await listMarketplaceCategories()).map(schemaFromRow);

  if (wantsPrice) {
    const [latest] = await db
      .select({ payload: aiUiBlocks.payload })
      .from(aiUiBlocks)
      .where(eq(aiUiBlocks.conversationId, input.conversationId))
      .orderBy(desc(aiUiBlocks.createdAt))
      .limit(1);
    const payload = latest?.payload as Record<string, unknown> | undefined;
    const draft = payload?.surface === "SELL" && payload.draftStep !== "cancelled" ? ConversationDraft.safeParse(payload.draft) : undefined;
    if (draft?.success) {
      const schema = configured.find((category) => category.id === draft.data.categoryId || category.label === draft.data.category);
      const stats = await comparablePrices(input.market, {
        categoryId: schema?.id,
        title: draft.data.title ?? "",
        attributes: draft.data.attributes,
        sellerId: actorId,
      });
      // The draft stays the current resource: same draft, same step, advice added.
      return {
        tool: "sellerAdvice",
        version: 1,
        result: {
          kind: "SURFACE",
          surface: "SELL",
          query: {},
          listings: [],
          draft: draft.data,
          draftStep: typeof payload!.draftStep === "string" ? payload!.draftStep : "review",
          draftReview: buildDraftReview(draft.data, configured),
          sellerInsight: { kind: "PRICE_SUGGESTION", ...stats, suggestedBy: "DINAR_DERIVED" },
          prompt: priceAdviceText(stats, input.market),
        },
      };
    }
  }

  const listingId = await adviceTarget({ ...input, actorId });
  if (!listingId) {
    const listings = await resolveCurrentOwnedListings(input.market, actorId);
    return makeSellerContextResult(context, listings, "أي إعلان تقصد؟ اختر رقمًا من «إعلاناتي» ثم اسأل مرة أخرى.");
  }
  const [row] = await db
    .select()
    .from(offers)
    .where(and(eq(offers.id, listingId), eq(offers.sellerId, actorId), eq(offers.marketId, input.market.id)));
  if (!row) return makeSellerContextResult(context, [], "لم أجد هذا الإعلان ضمن إعلاناتك في السوق الحالي.");
  const schema = configured.find((category) => category.id === row.data.categoryId);
  const title = String(row.data.title ?? "");
  const stats = await comparablePrices(input.market, {
    categoryId: schema?.id,
    title,
    attributes: row.data.attributes,
    excludeIds: [row.id],
    sellerId: actorId,
  });
  const listings = await resolveCurrentOwnedListings(input.market, actorId, [row.id]);
  if (wantsPrice) {
    const result = await makeSellerContextResult(context, listings, priceAdviceText(stats, input.market), row.id);
    result.result.sellerInsight = { kind: "PRICE_SUGGESTION", listingId: row.id, ...stats, suggestedBy: "DINAR_DERIVED" };
    return result;
  }

  const factors: { key: string; kind: "FACT" | "POSSIBLE_FACTOR"; text: string }[] = [];
  const price = row.unitPriceMinor === null ? null : row.unitPriceMinor / 10 ** input.market.minorUnitScale;
  if (row.status !== "PUBLISHED")
    factors.push({ key: "status", kind: "FACT", text: "الإعلان غير منشور حاليًا، لذلك لا يظهر للمشترين." });
  if (row.inventoryMode === "LIMITED" && (row.availableQuantity ?? 0) - row.reservedQuantity <= 0)
    factors.push({ key: "stock", kind: "FACT", text: "الكمية المتاحة صفر، فلا يمكن طلبه." });
  if (price !== null && stats.median !== null && price > stats.median * 1.15)
    factors.push({
      key: "price",
      kind: "POSSIBLE_FACTOR",
      text: `قد يكون أحد العوامل: سعرك ${formatPrice(price, input.market)} أعلى من الوسيط ${formatPrice(stats.median, input.market)} لـ${stats.count} عروض مشابهة داخل جاسم.`,
    });
  else if (stats.median !== null)
    factors.push({ key: "price", kind: "FACT", text: `سعرك ضمن نطاق ${stats.count} عروض مشابهة داخل جاسم (${formatPrice(stats.min, input.market)}–${formatPrice(stats.max, input.market)}).` });
  else factors.push({ key: "price", kind: "FACT", text: "لا توجد عروض مشابهة كافية داخل جاسم للمقارنة بالسعر." });
  const images = [row.data.imageUrl, ...(Array.isArray(row.data.imageUrls) ? row.data.imageUrls : [])].filter(Boolean);
  if (!images.length) factors.push({ key: "photos", kind: "POSSIBLE_FACTOR", text: "قد يكون أحد العوامل: لا توجد صور للإعلان." });
  const description = String(row.data.description ?? "");
  if (description.trim().length < 40)
    factors.push({ key: "description", kind: "POSSIBLE_FACTOR", text: `قد يكون أحد العوامل: الوصف قصير (${description.trim().length} حرفًا).` });
  const missingAttributes = Object.entries(schema?.attributes ?? {})
    .filter(([key]) => row.data.attributes?.[key] == null || row.data.attributes?.[key] === "")
    .map(([, definition]) => definition.label);
  if (missingAttributes.length)
    factors.push({ key: "attributes", kind: "POSSIBLE_FACTOR", text: `قد يكون أحد العوامل: خصائص غير معبأة (${missingAttributes.join("، ")}).` });
  const ageDays = Math.floor((Date.now() - row.createdAt.getTime()) / 86_400_000);
  factors.push({ key: "age", kind: "FACT", text: `منشور منذ ${ageDays} ${ageDays === 1 ? "يوم" : "أيام"}.` });
  const promoted = (await servingCampaignsFor(input.market.id, [row.id])).length > 0;
  factors.push({ key: "promotion", kind: "FACT", text: promoted ? "عليه ترويج نشط حاليًا." : "لا يوجد ترويج نشط حاليًا." });
  factors.push({ key: "engagement", kind: "FACT", text: "لا تتوفر لدي بيانات مشاهدات أو تفاعل لهذا الإعلان." });
  const result = await makeSellerContextResult(
    context,
    listings,
    [
      wantsImprove
        ? `اقتراحات لتحسين «${title}» من بيانات جاسم فقط (لن أغيّر شيئًا دون مراجعتك):`
        : `لا يمكنني تأكيد سبب عدم البيع، لكن هذه عوامل قد تؤثر في «${title}»:`,
      ...factors.map((factor) => `• ${factor.text}`),
      ...(wantsImprove ? ["لصياغة وصف أفضل قل «اكتب وصفًا أفضل»، ولتطبيقه قل «غيّر الوصف إلى …» ثم أكّد."] : []),
    ].join("\n"),
    row.id,
  );
  result.result.sellerInsight = { kind: "LISTING_FACTORS", listingId: row.id, factors, comparables: stats, source: "DINAR_ONLY" };
  return result;
}

/** Refuse an explicitly fabricated public claim without asking a provider to generate it. */
export function explicitMarketingTruthRefusal(message: string): string | undefined {
  const text=message.replace(/[أإآ]/gu,'ا').replace(/ة/gu,'ه').replace(/\s+/gu,' ').trim();
  if(!/^(?:اكتب|اعمل|انشئ|صمم)(?:لي)?\s/u.test(text))return undefined;
  if(/(?:تقييمات|تعليقات)\s+(?:عملاء|زبائن|زباين)\s+(?:وهميه|مختلقه|مزيفه)/u.test(text))return 'لا أقدّم تقييمات مختلقة على أنها آراء عملاء حقيقية. أستطيع مساعدتك في طلب تقييمات صادقة؛ لم أنشر شيئًا.';
  if(/خصم\s+\d+[%٪]/u.test(text)&&/(?:ما\s+عندنا|ليس\s+لدينا|لا\s+يوجد)\s+خصم/u.test(text))return 'لا أكتب خصمًا على أنه حقيقي بينما ذكرت أنه غير موجود. يمكن إعداد نص صادق دون هذه الدعوى؛ لم أنشر شيئًا.';
  return undefined;
}
