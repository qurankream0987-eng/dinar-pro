/**
 * Product options in the unified conversation — the seller's turn.
 *
 * UNDERSTAND → REVIEW → CONFIRM: this module reads the listing, shapes the draft with the pure rules
 * in options-draft.ts, and returns ONE card. It writes nothing: the card's confirmation (or «أكد»
 * after it) goes through the existing review path in seller-management.ts, which calls
 * `setListingOptions` — the same service `PUT /listings/:id/options` uses. Prices and ids stay the
 * engine's business (lib/product-options.ts); this file never computes a price.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { aiResultSets, conversations, db, offers } from "@workspace/db";
import { ListingOptionsInput } from "@workspace/api-zod/product-options";
import type { marketFor } from "../lib/markets";
import { listingOptionsOf, productOptionsEnabled, setListingOptions } from "../lib/product-options";
import type { ToolResult } from "./tool-registry";
import {
  applyOptionsEdits,
  foldArabic,
  namedKindsWithoutValues,
  parseOptionsMessage,
  previewIsStale,
  questionFor,
  suggestGroupLabels,
  summarizeDraft,
  toListingOptionsInput,
  validateDraft,
  type OptionsDraft,
  type StoredOptionGroup,
} from "./options-draft";

type Market = Awaited<ReturnType<typeof marketFor>>;
type SurfaceTurn = { tool: string; version: 1; result: ToolResult };

/** The card's payload: the draft the seller reviews, never a price the browser may trust. */
export type OptionsPreviewPayload = {
  previewId: string;
  mode: "REVIEW" | "READ";
  listingId: string;
  listingTitle: string;
  basePrice: { minor: number; scale: number; currency: string };
  groups: {
    id?: string;
    kind: string;
    label: string;
    selection: "SINGLE" | "MULTI";
    required: boolean;
    min: number;
    max: number;
    values: { id?: string; label: string; deltaMinor: number | null; available: boolean; colorHex?: string }[];
  }[];
  ask?: string;
  status: "PENDING" | "CONFIRMED" | "CANCELLED" | "EXPIRED";
};

type OwnedListing = {
  id: string;
  title: string;
  unitPriceMinor: number | null;
  status: string;
  category?: string;
  data: unknown;
};

const OPTION_WORDS = /(?:خيار|خيارات|احجام|حجم|مقاس|مقاسات|الوان|لون|اضافات|اضافه|سعه|سعات|خامه|خامات|ابعاد|نوع|انواع)/;
/** Managing options: a buyer asking «هل فيه سعة 256؟» is never a seller turn. */
const MANAGEMENT_WORDS = /(?:اضف|اضيف|ضيف|احذف|امسح|شيل|اجعل|خلي|خلى|غير|عدل|اعرض|ورني|وريني|اريد|ابغى|بدي|حط|ابدل|خيارات)/;
// English: the same two conditions (a group noun AND a managing verb), so an English buyer's
// «does it come in size 44?» stays a buyer turn.
const OPTION_WORDS_EN = /\b(?:options?|sizes?|colou?rs?|variants?|capacit(?:y|ies)|materials?|dimensions?|add ons?|flavou?rs?)\b/;
const MANAGEMENT_WORDS_EN = /\b(?:add|adding|remove|removing|delete|set|change|edit|update|make|show|list|create|disable|enable|options?)\b/;

export function isProductOptionsRequest(message: string) {
  const folded = foldArabic(message);
  const arabic = OPTION_WORDS.test(folded) && MANAGEMENT_WORDS.test(folded);
  const english = OPTION_WORDS_EN.test(folded) && MANAGEMENT_WORDS_EN.test(folded);
  return arabic || english;
}

async function ownedListings(market: Market, actorId: string): Promise<OwnedListing[]> {
  const rows = await db
    .select({ id: offers.id, unitPriceMinor: offers.unitPriceMinor, status: offers.status, data: offers.data })
    .from(offers)
    .where(and(eq(offers.sellerId, actorId), eq(offers.marketId, market.id), inArray(offers.status, ["PUBLISHED", "PAUSED", "DRAFT"])))
    .orderBy(desc(offers.updatedAt))
    .limit(24);
  return rows.map((row) => ({
    id: row.id,
    title: typeof (row.data as { title?: unknown } | null)?.title === "string" ? String((row.data as { title: string }).title) : "إعلان",
    unitPriceMinor: row.unitPriceMinor,
    status: row.status,
    // The category is used only to suggest group labels; it never restricts the model.
    category:
      typeof (row.data as { category?: unknown } | null)?.category === "string"
        ? String((row.data as { category: string }).category)
        : undefined,
    data: row.data,
  }));
}

/** «برغر اللحم» picks «برغر لحم كلاسيك» by the words the seller used. */
function bestMatch(listings: OwnedListing[], wanted: string) {
  const tokens = foldArabic(wanted).split(/\s+/).filter((token) => token.length > 2);
  if (!tokens.length) return undefined;
  const scored = listings
    .map((listing) => ({ listing, score: tokens.filter((token) => foldArabic(listing.title).includes(token)).length }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score);
  if (!scored.length) return undefined;
  if (scored.length > 1 && scored[0].score === scored[1].score) return { ambiguous: scored.map((entry) => entry.listing) };
  return { listing: scored[0].listing };
}

/** The listing the conversation is about: the last card that named exactly one of the seller's. */
async function contextualListing(conversationId: string, market: Market, owned: OwnedListing[]) {
  const sets = await db
    .select({ resourceIds: aiResultSets.resourceIds })
    .from(aiResultSets)
    .where(and(eq(aiResultSets.conversationId, conversationId), eq(aiResultSets.marketId, market.id)))
    .orderBy(desc(aiResultSets.createdAt))
    .limit(6);
  for (const set of sets) {
    if (Array.isArray(set.resourceIds) && set.resourceIds.length === 1) {
      const found = owned.find((listing) => listing.id === set.resourceIds[0]);
      if (found) return found;
    }
  }
  return undefined;
}

const emptyTurn = (prompt: string, ownerId: string, listings: OwnedListing[] = []): SurfaceTurn => ({
  tool: "productOptions",
  version: 1,
  result: {
    kind: "SURFACE",
    surface: "MY_LISTINGS",
    resultSetId: randomUUID(),
    resourceIds: listings.map((listing) => listing.id),
    query: { kind: "SELLER_CONTEXT", ownerId },
    listings: [],
    prompt,
  },
});

const choicesTurn = (prompt: string, ownerId: string, listings: OwnedListing[]): SurfaceTurn => ({
  tool: "productOptions",
  version: 1,
  result: {
    kind: "SURFACE",
    surface: "MY_LISTINGS",
    resultSetId: randomUUID(),
    resourceIds: listings.map((listing) => listing.id),
    query: { kind: "SELLER_CONTEXT", ownerId },
    listings: [],
    prompt,
  },
});

const cardPayload = (
  input: { previewId: string; mode: "REVIEW" | "READ"; listing: OwnedListing; market: Market; draft: OptionsDraft; status: OptionsPreviewPayload["status"]; ask?: string },
): OptionsPreviewPayload => ({
  previewId: input.previewId,
  mode: input.mode,
  listingId: input.listing.id,
  listingTitle: input.listing.title,
  basePrice: { minor: input.listing.unitPriceMinor ?? 0, scale: input.market.minorUnitScale, currency: input.market.currencyCode },
  groups: input.draft.groups.map((group) => ({
    ...(group.id ? { id: group.id } : {}),
    kind: group.kind,
    label: group.label,
    selection: group.selection,
    required: group.required,
    min: group.min,
    max: group.max,
    values: group.values.map((value) => ({
      ...(value.id ? { id: value.id } : {}),
      label: value.label,
      deltaMinor: value.deltaMinor,
      available: value.available,
      ...(value.colorHex ? { colorHex: value.colorHex } : {}),
    })),
  })),
  ...(input.ask ? { ask: input.ask } : {}),
  status: input.status,
});

export async function executeProductOptionsTurn(input: {
  conversationId: string;
  message: string;
  market: Market;
  actorId?: string;
}): Promise<SurfaceTurn | null> {
  if (!input.actorId) return null;
  if (!isProductOptionsRequest(input.message)) return null;
  const parsed = parseOptionsMessage(input.message, { scale: input.market.minorUnitScale });
  if (!parsed.read && !parsed.listProducts && !parsed.productTitle && !parsed.edits.length) return null;
  // The seller writes Arabic or English; the answers follow the language they wrote in.
  const arabic = /[\u0600-\u06FF]/u.test(input.message);
  const t = (ar: string, en: string) => (arabic ? ar : en);
  if (!productOptionsEnabled())
    return emptyTurn(t("خيارات المنتجات غير متاحة حاليًا في هذا السوق؛ لم يتغير شيء.", "Product options are not available in this market yet; nothing changed."), input.actorId);

  const owned = await ownedListings(input.market, input.actorId);
  if (!owned.length)
    return emptyTurn(
      t("لا تملك إعلانًا منشورًا أو متوقفًا في هذا السوق بعد. أنشئ إعلانًا أولًا، ثم نضيف خياراته.", "You have no published or paused listing in this market yet. Create one first, then we can add its options."),
      input.actorId,
    );

  let listing: OwnedListing | undefined;
  if (parsed.productTitle) {
    const match = bestMatch(owned, parsed.productTitle);
    const ambiguous = match && "ambiguous" in match ? match.ambiguous : undefined;
    if (ambiguous) {
      const numbered = ambiguous.slice(0, 5);
      return choicesTurn(
        `${t("أي منتج تقصد؟", "Which product do you mean?")}\n${numbered.map((item, index) => `${index + 1}. ${item.title}`).join("\n")}\n${t("اكتب رقمه أو اسمه.", "Reply with its number or its name.")}`,
        input.actorId,
        numbered,
      );
    }
    if (match && "listing" in match) listing = match.listing;
    if (!listing)
      return choicesTurn(
        `لم أجد إعلانًا باسم «${parsed.productTitle}» في إعلاناتك. اختر من إعلاناتك:\n${owned.slice(0, 5).map((item, index) => `${index + 1}. ${item.title}`).join("\n")}`,
        input.actorId,
        owned.slice(0, 5),
      );
  }
  listing ??= await contextualListing(input.conversationId, input.market, owned);
  if (!listing) {
    if (parsed.listProducts || owned.length > 1) {
      const listed = owned.slice(0, 5);
      return choicesTurn(
        `${t("أي منتج تريد إدارة خياراته؟", "Which product's options do you want to manage?")}\n${listed.map((item, index) => `${index + 1}. ${item.title}`).join("\n")}`,
        input.actorId,
        listed,
      );
    }
    listing = owned[0];
  }

  const row = await db
    .select({ id: offers.id, unitPriceMinor: offers.unitPriceMinor, data: offers.data, updatedAt: offers.updatedAt })
    .from(offers)
    .where(and(eq(offers.id, listing.id), eq(offers.sellerId, input.actorId), eq(offers.marketId, input.market.id)))
    .limit(1);
  if (!row.length)
    return emptyTurn(t("لم يعد هذا الإعلان متاحًا للإدارة في سوقك الحالي.", "This listing is no longer available to manage in your current market."), input.actorId);
  const current = listingOptionsOf(row[0].data);
  const stored: StoredOptionGroup[] = (current?.groups ?? []).map((group) => ({
    id: group.id,
    kind: group.kind,
    label: group.label,
    selection: group.selection,
    required: group.required,
    min: group.min,
    max: group.max,
    values: group.values.map((value) => ({
      id: value.id,
      label: value.label,
      deltaMinor: value.deltaMinor,
      available: value.available,
      ...(value.colorHex ? { colorHex: value.colorHex } : {}),
    })),
  }));
  const baseMinor = row[0].unitPriceMinor ?? 0;
  const scale = input.market.minorUnitScale;
  const currency = input.market.currencyCode;
  const previewId = randomUUID();

  if (parsed.read) {
    const draft: OptionsDraft = { groups: applyOptionsEdits(stored, [], { baseMinor, scale }).draft.groups };
    return {
      tool: "productOptions",
      version: 1,
      result: {
        kind: "SURFACE",
        surface: "MY_LISTINGS",
        resultSetId: previewId,
        resourceIds: [listing.id],
        resourceId: listing.id,
        query: { kind: "SELLER_CONTEXT", ownerId: input.actorId },
        listings: [],
        optionsPreview: cardPayload({ previewId, mode: "READ", listing, market: input.market, draft, status: "CONFIRMED" }),
        prompt:
          draft.groups.length
            ? `هذه خيارات «${listing.title}» كما هي محفوظة الآن. قل مثلًا: «أضف لونا كحلي بلا فرق سعر» أو «غير سعر الحجم الكبير إلى 5».`
            : `«${listing.title}» بلا خيارات بعد. قل مثلًا: «أضف أحجامًا: صغير بدينارين، كبير بأربعة».`,
      },
    };
  }

  const merged = applyOptionsEdits(stored, parsed.edits, { baseMinor, scale });
  const kinds = namedKindsWithoutValues(parsed, input.message);

  if (!parsed.edits.length) {
    if (kinds.length) return emptyTurn(kinds.map(questionFor).join("\n"), input.actorId, [listing]);
    // No group named: suggest what this product usually needs, never restrict it to that.
    const suggested = suggestGroupLabels({ category: listing.category, title: listing.title });
    return emptyTurn(
      t(
        `أي خيارات تريد لـ«${listing.title}»؟ مثال: ${suggested.map((label) => `«${label}»`).join("، ")} — أو أي مجموعة تسميها بنفسك مثل «النكهة: فراولة، شوكولاتة». اذكر القيم وسعر كل قيمة تختلف، أو «بلا فرق سعر».`,
        `Which options do you want for «${listing.title}»? For example: ${suggested.join(", ")} — or any group you name yourself, like "Flavour: vanilla, chocolate". Give the values and the price of any value that differs, or say "no extra".`,
      ),
      input.actorId,
      [listing],
    );
  }
  if (merged.problems.length) return emptyTurn(merged.problems.join("\n"), input.actorId, [listing]);

  const validation = validateDraft(merged.draft);
  const ask = merged.asks[0];
  if (!validation.length && !ask) {
    // A complete draft: a PENDING review, shown as a card. Nothing is written yet. The turn's own
    // transaction persists this result set (routes/ai.ts) — the same path every other review card
    // uses — so the review cannot be written twice.
    const beforeValue = summarizeDraft({ groups: applyOptionsEdits(stored, [], { baseMinor, scale }).draft.groups }, { scale, currency });
    const afterValue = summarizeDraft(merged.draft, { scale, currency });
    return {
      tool: "productOptions",
      version: 1,
      result: {
        kind: "SURFACE",
        surface: "MY_LISTINGS",
        resultSetId: previewId,
        resourceIds: [listing.id],
        resourceId: listing.id,
        query: {
          kind: "LISTING_PREVIEW",
          ownerId: input.actorId,
          listingId: listing.id,
          operation: "OPTIONS",
          status: "PENDING",
          // The exact product state the card was built from; a later change makes the review stale.
          expectedUpdatedAt: new Date(row[0].updatedAt).toISOString(),
          optionsBody: toListingOptionsInput(merged.draft),
          fieldLabel: "خيارات المنتج",
          beforeValue,
          afterValue,
          listingTitle: listing.title,
          request: input.message.slice(0, 2000),
        },
        listings: [],
        managementPreview: {
          previewId,
          action: "OPTIONS",
          listingId: listing.id,
          listingTitle: listing.title,
          fieldLabel: "خيارات المنتج",
          beforeValue,
          afterValue,
          status: "PENDING",
        },
        optionsPreview: cardPayload({ previewId, mode: "REVIEW", listing, market: input.market, draft: merged.draft, status: "PENDING" }),
        prompt: t("راجع الخيارات وعدّل ما تريد، ثم احفظ. لا يتغير المنتج قبل حفظك.", "Review and edit the options, then save. Nothing changes on the product before you save."),
      },
    };
  }

  // Incomplete: the card carries what was understood, with the one question still open.
  return {
    tool: "productOptions",
    version: 1,
    result: {
      kind: "SURFACE",
      surface: "MY_LISTINGS",
      resultSetId: previewId,
      resourceIds: [listing.id],
      resourceId: listing.id,
      query: { kind: "SELLER_CONTEXT", ownerId: input.actorId },
      listings: [],
      optionsPreview: cardPayload({
        previewId,
        mode: "REVIEW",
        listing,
        market: input.market,
        draft: merged.draft,
        status: "PENDING",
        ...(ask ?? validation[0] ? { ask: ask ?? validation[0] } : {}),
      }),
      prompt: ask ?? validation[0] ?? t("أكمل الخيارات قبل الحفظ.", "Complete the options before saving."),
    },
  };
}

/**
 * The card's save: the seller's edited draft, reviewed and validated by the engine, written through
 * `setListingOptions` in one transaction, and the review closed in the same transaction.
 */
export async function saveOptionsPreview(input: {
  previewId: string;
  ownerId: string;
  market: Market;
  groups: unknown;
}) {
  const body = ListingOptionsInput.parse(input.groups);
  return db.transaction(async (tx) => {
    const [set] = await tx
      .select()
      .from(aiResultSets)
      .where(and(eq(aiResultSets.id, input.previewId), eq(aiResultSets.marketId, input.market.id)))
      .for("update")
      .limit(1);
    if (!set) throw Object.assign(new Error("المعاينة غير موجودة"), { status: 404 });
    // Ownership through the conversation that owns the review — the same rule the confirmation path
    // in seller-management.ts applies, so another seller's preview is a plain 404.
    const [owner] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.id, set.conversationId), eq(conversations.ownerUserId, input.ownerId), eq(conversations.marketId, input.market.id)))
      .limit(1);
    if (!owner) throw Object.assign(new Error("المعاينة غير موجودة"), { status: 404 });
    const query = set.query as { kind?: string; ownerId?: string; listingId?: string; status?: string; expectedUpdatedAt?: string };
    if (query.kind !== "LISTING_PREVIEW" || query.ownerId !== input.ownerId || query.status !== "PENDING")
      throw Object.assign(new Error("المعاينة غير صالحة أو انتهت"), { status: 409 });
    if (!query.listingId) throw Object.assign(new Error("المعاينة غير صالحة"), { status: 409 });
    // Ownership and the product's own state, checked inside the write's transaction.
    const [product] = await tx
      .select({ sellerId: offers.sellerId, updatedAt: offers.updatedAt })
      .from(offers)
      .where(and(eq(offers.id, query.listingId), eq(offers.marketId, input.market.id)))
      .for("update")
      .limit(1);
    if (!product || product.sellerId !== input.ownerId) throw Object.assign(new Error("هذا الإعلان ليس لك"), { status: 403 });
    if (previewIsStale(query.expectedUpdatedAt, product.updatedAt))
      throw Object.assign(new Error("تغيّر الإعلان بعد فتح البطاقة؛ اطلب الخيارات من جديد لتراجع أحدث نسخة."), { status: 409 });
    const saved = await setListingOptions({ listingId: query.listingId, ownerId: input.ownerId, marketId: input.market.id, options: body }, tx);
    await tx
      .update(aiResultSets)
      .set({ query: { ...query, status: "CONFIRMED" } })
      .where(eq(aiResultSets.id, set.id));
    return { status: "CONFIRMED" as const, listingId: saved.listingId, options: saved.options, updatedAt: saved.updatedAt };
  });
}
