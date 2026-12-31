/**
 * Jassim's advice from its own stores (DINAR_JASSIM_STORE_ADVICE, off by default; owner's ordered items, item 4).
 * After an ordinary conversation answer, Jassim may add one «قد يعجبك» card: a published product, or a
 * verified place, from Jassim's own records that matches what the person said.
 *
 *   - Separate from paid ads: the read is organic only (no sponsored placement, no ad score), so money
 *     neither adds a suggestion nor changes which one is chosen. The card says it is not an ad.
 *   - One at a time: at most one card per conversation in STORE_ADVICE_MIN_GAP_MS and after
 *     STORE_ADVICE_MIN_REPLIES other answers; never the same product twice in a conversation.
 *   - Nothing when nothing fits: a product counts only when an item word the person used is a whole
 *     word of its title (the description alone is not enough); a place only on an exact (not broadened) match.
 *   - Fixed code only: the person's words are read by the search's own normalisation; no model is called.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db, messages } from "@workspace/db";
import { composeEntityDirectory } from "@workspace/api-zod/entity-card";
import { ComposedSurfaceSchema, type ComposedSurface } from "@workspace/api-zod/surface-composition";
import { normalizeSearch } from "../ai/search-context";
import { isRequestOnly } from "./arabic-search-terms";
import { relevanceScore } from "./search-relevance";
import { searchMarketplaceListingsSplit } from "./marketplace-listings";
import { searchPublicBusinesses } from "./business-directory";
import type { ListingRecord } from "./dinar-data";

export const jassimStoreAdviceEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_JASSIM_STORE_ADVICE?.trim().toLowerCase() === "true";

export const STORE_ADVICE_MIN_GAP_MS = 30 * 60_000;
export const STORE_ADVICE_MIN_REPLIES = 4;

type Market = Parameters<typeof searchMarketplaceListingsSplit>[0];

/** Words of a conversation that never name a thing to buy or a place to go. */
const STOP = new Set([
  "كيف", "ليش", "لماذا", "متى", "وين", "اين", "ماذا", "ما", "هو", "هي", "انا", "انت", "احنا", "نحن", "هم", "اللي", "الذي", "التي",
  "هذا", "هذه", "هذي", "هاد", "هادا", "هاي", "ذلك", "تلك", "هيك", "كذا", "كمان", "ايضا", "برضو", "مثل", "زي", "بين", "بعد", "قبل",
  "اكثر", "اقل", "كثير", "قليل", "جدا", "كتير", "شوي", "شوية", "يعني", "ممكن", "لازم", "يجب", "عشان", "علشان", "لان", "لانه", "حتى",
  "افضل", "احسن", "اسوا", "طريقه", "طريقة", "نصيحه", "نصيحة", "انصحني", "تنصحني", "رايك", "رأيك", "فكره", "فكرة", "سؤال", "اسال",
  "وقت", "يوم", "ايام", "اسبوع", "الاسبوع", "شهر", "سنه", "سنة", "مره", "مرة", "الجاي", "القادم", "الماضي", "امس", "هلق", "الحين", "الان",
  "ناس", "كل", "بعض", "غير", "شغل", "عمل", "حياه", "حياة", "مشكله", "مشكلة", "سبب", "شكرا", "مرحبا", "اهلا", "السلام", "عليكم", "تمام",
  "رايح", "رايحه", "رايحة", "ناوي", "ناويه", "بفكر", "افكر", "بحتاج", "احتاج", "نحتاج", "تحتاج", "يحتاج", "شيء", "اشياء", "حاجه", "حاجة",
  "حالك", "حالكم", "كيفك", "كيفكم", "اخبارك", "جاسم", "مساعد", "ساعدني", "ساعد", "اعرف", "تعرف", "بدك", "بدكم", "عندنا", "معي", "معك", "معنا",
  "اطلع", "نطلع", "اروح", "نروح", "اخذ", "اخد", "ناخذ", "اجيب", "نجيب", "اعمل", "نعمل", "اسوي", "نسوي", "اشتري", "نشتري", "بتنصحني", "تنصح",
]);

/** Pure: the item words of a message, longest first (at most five), as the search normalises them. */
export function adviceTokens(message: string): string[] {
  const words = normalizeSearch(message)
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .map((word) => word.replace(/^(?:وال|بال|لل|ال)/u, ""))
    .filter((word) => word.length >= 3 && word.length <= 24 && !/[\d٠-٩]/u.test(word) && !STOP.has(word) && !STOP.has(`ال${word}`) && !isRequestOnly([word]));
  return [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, 5);
}

/** Pure: is this answer an ordinary conversation reply (the moment for one suggestion)? */
export function isConversationAnswer(result: { kind?: string; surface?: string; advice?: unknown; displaySurface?: unknown; relatesToAction?: unknown }) {
  const advice = (result.advice ?? {}) as { kind?: unknown; authority?: unknown; scope?: unknown; commercial?: unknown };
  return result.kind === "SURFACE" && result.surface === "ADVICE" && !result.displaySurface && !result.relatesToAction &&
    advice.kind === "CONVERSATIONAL_RESPONSE" && advice.authority === "MODEL" && advice.scope === "GENERAL_KNOWLEDGE" && advice.commercial !== true;
}

/** The conversation's earlier suggestions: when the last one was, how many answers came after it, and what was shown. */
async function adviceHistory(conversationId: string) {
  const rows = await db
    .select({ createdAt: messages.createdAt, advice: sql<{ listingId?: string; placeKey?: string } | null>`${messages.metadata} -> 'storeAdvice'` })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.actor, "ASSISTANT")))
    .orderBy(desc(messages.createdAt))
    .limit(200);
  const last = rows.findIndex((row) => row.advice);
  const shown = new Set(rows.flatMap((row) => [row.advice?.listingId, row.advice?.placeKey].filter((id): id is string => typeof id === "string")));
  return { since: last === -1 ? Infinity : last, lastAt: last === -1 ? undefined : rows[last]!.createdAt, shown };
}

/** Pure: may a new suggestion be shown now? */
export function adviceDue(history: { since: number; lastAt?: Date }, now = Date.now()) {
  return !history.lastAt || (history.since >= STORE_ADVICE_MIN_REPLIES && now - history.lastAt.getTime() >= STORE_ADVICE_MIN_GAP_MS);
}

/** Pure: the best organic listing for the words, or undefined. Ties keep the search's own order. */
export function chooseListing(listings: readonly ListingRecord[], tokens: readonly string[], skip: { actorId?: string; shown: Set<string> }) {
  let best: { listing: ListingRecord; matched: string[]; score: number; index: number } | undefined;
  listings.forEach((listing, index) => {
    if (listing.sellerId === skip.actorId || skip.shown.has(listing.id)) return;
    const title = normalizeSearch(listing.title);
    const matched = tokens.filter((token) => relevanceScore(title, [token]) >= 3);
    if (!matched.length) return;
    const score = matched.length * 10 + relevanceScore(title, matched);
    if (!best || score > best.score) best = { listing, matched, score, index };
  });
  return best;
}

const IMAGE = /^(?:\/(?!\/)[A-Za-z0-9/_\-.%]{1,300}|https:\/\/[A-Za-z0-9.\-]{1,253}(?::[0-9]{1,5})?\/[A-Za-z0-9/_\-.%?=&~+]{0,400})$/;
const ADVICE_NOTE = "اقتراح من متاجر جاسم حسب كلامك، وليس إعلانًا مدفوعًا: الإعلان لا يغيّر ما أقترحه.";

/** Pure: the «قد يعجبك» card for one listing. */
export function listingAdviceSurface(listing: ListingRecord, matched: readonly string[]): ComposedSurface {
  const price = listing.unitPrice ? `${listing.unitPrice} ${listing.currency}` : undefined;
  const image = typeof listing.imageUrl === "string" && IMAGE.test(listing.imageUrl) ? listing.imageUrl : undefined;
  return ComposedSurfaceSchema.parse({
    version: 1,
    label: "قد يعجبك من متاجر جاسم",
    size: "COMPACT",
    state: "READY",
    testId: "jassim-store-advice",
    sections: [
      { type: "header", title: "قد يعجبك من متاجر جاسم", subtitle: `لأنك ذكرت «${matched.join("» و«").slice(0, 120)}»`, badge: { label: "اقتراح جاسم", tone: "INFO" }, icon: "SPARKLE" },
      {
        type: "options",
        label: "اقتراح واحد",
        layout: "LIST",
        items: [{
          key: "advice-listing",
          title: listing.title.slice(0, 120),
          ...(price ? { subtitle: price } : {}),
          ...(image ? { image: { src: image, alt: listing.title.slice(0, 120) } } : {}),
          ...(listing.city ? { facts: [{ label: "المدينة", value: String(listing.city).slice(0, 120) }] } : {}),
          actions: [{ kind: "NAVIGATE", label: "اعرض المنتج", path: `/listings/${listing.id}`, emphasis: "SECONDARY", testId: "jassim-store-advice-open" }],
          testId: "jassim-store-advice-item",
        }],
      },
      { type: "notice", tone: "INFO", text: ADVICE_NOTE },
    ],
  });
}

export type StoreAdvice = { surface: ComposedSurface; record: { listingId?: string; placeKey?: string } };

/**
 * One suggestion for this answer, or null: the flag, the moment, the pause since the last one, then a
 * product (organic search per item word), then a place (exact match only). Never throws.
 */
export async function storeAdviceFor(input: { market: Market; conversationId: string; message: string; actorId?: string; result: Parameters<typeof isConversationAnswer>[0] }): Promise<StoreAdvice | null> {
  if (!jassimStoreAdviceEnabled() || !isConversationAnswer(input.result)) return null;
  const tokens = adviceTokens(input.message);
  if (!tokens.length) return null;
  try {
    const history = await adviceHistory(input.conversationId);
    if (!adviceDue(history)) return null;
    const reads = await Promise.all(tokens.map((token) =>
      searchMarketplaceListingsSplit(input.market, { search: token, conversational: true, sponsoredPlacement: false, limit: 12, ...(input.actorId ? { viewerId: input.actorId } : {}) })));
    const seen = new Set<string>();
    const pool = reads.flatMap((read) => read.organic).filter((listing) => !seen.has(listing.id) && seen.add(listing.id));
    const chosen = chooseListing(pool, tokens, { actorId: input.actorId, shown: history.shown });
    if (chosen) return { surface: listingAdviceSurface(chosen.listing, chosen.matched), record: { listingId: chosen.listing.id } };
    const places = await searchPublicBusinesses(input.market as never, { query: tokens[0]! }, 1);
    const place = places.broadened ? undefined : places[0];
    const placeKey = place ? `place:${String((place as { id?: unknown }).id ?? (place as { name?: unknown }).name ?? "").slice(0, 80)}` : undefined;
    if (!place || !placeKey || history.shown.has(placeKey)) return null;
    const directory = composeEntityDirectory([place], "ar", { title: "قد يعجبك هذا المكان من جاسم" });
    const surface = ComposedSurfaceSchema.parse({ ...directory, testId: "jassim-store-advice", sections: [...directory.sections, { type: "notice", tone: "INFO", text: ADVICE_NOTE }].slice(0, 16) });
    return { surface, record: { placeKey } };
  } catch {
    return null;
  }
}
