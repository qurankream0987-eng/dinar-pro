/**
 * Jassim Ads — Phase 1 conversation entry (behind DINAR_JASSIM_ADS). Claims only explicit
 * marketing-advice requests from a signed-in seller and answers from the seller's own facts:
 *   «ساعدني أسوّق متجري» / «شو أروّج؟»      → opportunities (incl. «جاسم روح بيع لي» demand)
 *   «اكتب لي نص إعلاني للثاني»               → three copy drafts from the listing's own facts
 *   «كيف تسير حملاتي؟» / «تقرير الترويج»     → server-attributed campaign results
 * Buying, pausing or cancelling a promotion is left to the existing promotion turn (confirmation,
 * server price, receipt). Nothing here charges or changes anything.
 */
import { foldArabicLetters, normalizeDigits } from "./arabic-normalization";
import { makeSellerContextResult, resolveCurrentOwnedListings } from "./seller-management";
import { adCopyDrafts, adsOpportunities, jassimAdsEnabled, sellerAdsListings, sellerAdsReport } from "../lib/jassim-ads";
import type { marketFor } from "../lib/markets";
import { and, desc, eq } from "drizzle-orm";
import { aiUiBlocks, db } from "@workspace/db";
import { campaignResults } from "../lib/promotion-campaigns";
import { adsCampaignConversationTurn, adsCatalogRows, adsNoticeTurn, subjectPickRecord, type AdsTurnOutcome } from "./task-session/ads-campaign-service.ts";
import { AD_PLACEMENT_LABELS } from "../lib/ads/catalog-cells";
import { adviceIntent, answerCatalogQuestion, optionsCard } from "../lib/ads/ads-advice";
import { answerShelfQuestion } from "../lib/ads/shelf";
import { goSellPlanFor, goSellPrompt } from "../lib/ads/go-sell";
import { salesAgentEnabled } from "../lib/sales-agent";
import { parsePreferenceCommand, parseAllAdsCommand } from "../lib/ads/ad-preferences";
import { hasPaidPlan } from "../lib/business";
import { preferenceCardFor, setAdPreferenceFor, setAllAdsFor } from "../lib/ad-preferences-store";
import { formatMinorAmount } from "../lib/commercial-policy";
import { randomUUID } from "node:crypto";

/** The seller's own listing currently in view in this conversation (latest card), if any. */
async function listingInView(conversationId: string, ownedIds: string[]) {
  const blocks = await db.select({ payload: aiUiBlocks.payload }).from(aiUiBlocks).where(and(eq(aiUiBlocks.conversationId, conversationId))).orderBy(desc(aiUiBlocks.createdAt)).limit(10);
  for (const block of blocks) {
    const payload = (block.payload ?? {}) as { resourceId?: unknown; resourceIds?: unknown };
    const ids = [payload.resourceId, ...(Array.isArray(payload.resourceIds) ? payload.resourceIds : [])].filter((id): id is string => typeof id === "string");
    const owned = ids.filter((id) => ownedIds.includes(id));
    if (owned.length === 1) return owned[0];
    if (owned.length > 1) return undefined;
  }
  return undefined;
}

type Market = Awaited<ReturnType<typeof marketFor>>;

export function normalizeAdsText(message: string) {
  return foldArabicLetters(normalizeDigits(message)).replace(/ة/g, "ه").replace(/[؟?!،,؛;:.()«»"'\-]+/g, " ").replace(/\s+/g, " ").trim();
}

const OVERVIEW = /(?:ساعدني|كيف|علمني)\s+(?:ف[يى]\s+)?(?:ا|أ)?(?:سوق|سوّق|روج|روّج|تسويق)|(?:فرص|اقتراحات)\s+(?:ال)?(?:تسويق|ترويج)|(?:شو|ايش|وش|ماذا|ما(?:ذا)?\s+الذي)\s+(?:ا|أ)?روج|سوق(?:\s+لي)?\s+متجري|(?:دير|ادر|أدر)\s+(?:لي\s+)?(?:ال)?تسويق|جاسم\s+ادز|مدير\s+(?:ال)?تسويق/u;
const COPY = /(?:اكتب|جهز|اقترح|صغ)\s+(?:لي\s+)?(?:نص(?:ا)?\s+(?:اعلاني|ترويجي|اعلان)|نصوص\s+(?:اعلانيه|ترويجيه)|كابشن|صيغه\s+اعلان)/u;
/** «روّج لهذا المنتج», «روج الإعلان هذا», «أعلن عن منتجي»: the plan for the listing in view. */
const PROMOTE_THIS = /(?:روّج|روج|اعلن|سوق|سوّق)\s+(?:لي\s+)?(?:ل|عن\s+)?(?:هذا|هذه|هاد|هادا|المنتج|منتجي|الخدمه|خدمتي|العرض)|(?:روّج|روج)\s+(?:لل|ل)?(?:اول|ثاني|ثالث|رابع|خامس|[1-5])(?:\s|$)/u;
/** «عندي 100 قطعة من هذا المنتج أريد بيعها»: stock to move, the same plan with the quantity noted. */
const SELL_STOCK = /عندي\s+(\d{1,6})\s+(?:قطعه|قطع|حبه|حبات|وحده|وحدات|كرتونه|كراتين)(?:.*?)(?:ابيعها|بيعها|ابيعهم|بيعهم|اصرفها|اسوقها)/u;
/** «روّج لمتجري», «أريد ترويج متجري», «سوّق متجري»: the store plan (not a single listing). */
const STORE = /(?:روّج|روج|اعلن|سوق|سوّق|اسوق|تسويق|ترويج)\s+(?:لي\s+)?(?:ل|عن\s+)?متجري|(?:ترويج|تسويق|اعلان)\s+(?:لل)?متجر(?:ي)?(?:\s|$)/u;
/** Jassim Go Sell for Me phrasing: more customers / more sales for this product, service or offer. */
const GROW = /(?:اريد|ابي|ابغي|بدي|ودي)\s+(?:زبائن|عملاء|مشترين|زباين)\s+(?:اكثر|اكتر)|(?:كيف|ساعدني)\s+(?:ازيد|ارفع|ابيع)\s+(?:فرص\s+)?(?:بيع|مبيعات)?\s*(?:هذا|هذه|هاد|المنتج|الخدمه|العرض)|ساعدني\s+ابيع\s+(?:هذا|هذه|المنتج|الخدمه|العرض|مخزون)/u;
/** The sentence points at one listing (the one in view or a named one), not the whole account. */
const NAMES_ONE_LISTING = /(?:^|\s)(?:ل|ل?ه)?(?:هذا|هذه|هاد|هادا|المنتج|الخدمه|العرض)(?:\s|$)|(?:^|\s)لل(?:منتج|خدمه|عرض)(?:\s|$)/u;
const REPORT = /(?:كيف|شو|ما)\s+(?:تسير|اداء|نتائج|وضع)\s+(?:ال)?(?:حملات[يى]?|حملتي|ترويج[يى]?|الترويج)|تقرير\s+(?:ال)?(?:تسويق|ترويج|حملات)/u;
/**
 * «أريد التحكم بإعلاناتي», «إعدادات إعلاناتي»: the viewer's own per-placement switch. A bare
 * «إعلاناتي» / «اعرض إعلاناتي» is the seller's own listings (seller management), never this card.
 */
const PREFERENCES = /(?:تحكم|اعدادات|اعداد|ضبط)\s+(?:في\s+|ب)?(?:ال)?اعلانات|(?:ال)?اعلانات\s+(?:ال)?تي\s+(?:تظهر|اراها)/u;

const ORDINALS: [RegExp, number][] = [
  [/(?:^|\s)(?:لل|ل|ال)?(?:اول|الاولى|1)(?:\s|$)/u, 0],
  [/(?:^|\s)(?:لل|ل|ال)?(?:ثاني|الثانيه|2)(?:\s|$)/u, 1],
  [/(?:^|\s)(?:لل|ل|ال)?(?:ثالث|الثالثه|3)(?:\s|$)/u, 2],
  [/(?:^|\s)(?:لل|ل|ال)?(?:رابع|الرابعه|4)(?:\s|$)/u, 3],
  [/(?:^|\s)(?:لل|ل|ال)?(?:خامس|الخامسه|5)(?:\s|$)/u, 4],
];

export function adsIntent(
  message: string,
): "OVERVIEW" | "COPY" | "REPORT" | "PLAN" | "STORE" | "PREFERENCES" | "ADVICE" | undefined {
  const t = normalizeAdsText(message);
  if (parsePreferenceCommand(message) || parseAllAdsCommand(message)) return "PREFERENCES";
  if (PREFERENCES.test(t)) return "PREFERENCES";
  // A question about the catalog is answered before any campaign is opened: the seller may be
  // asking to understand the options, not to buy one now.
  if (adviceIntent(message)) return "ADVICE";
  if (COPY.test(t)) return "COPY";
  if (STORE.test(t) && !/مخزون/.test(t)) return "STORE";
  if (SELL_STOCK.test(t) || PROMOTE_THIS.test(t) || GROW.test(t)) return "PLAN";
  if (REPORT.test(t)) return "REPORT";
  if (OVERVIEW.test(t)) return "OVERVIEW";
  return undefined;
}

/** What «روح بيع لي» costs in this market now, shortest period first. */
async function demandPrices(market: Market) {
  return (await adsCatalogRows(market.id))
    .filter((row) => row.placement === "DEMAND" && row.available && !row.perClickMinor)
    .sort((a, b) => a.durationDays - b.durationDays)
    .map((row) => ({ days: row.durationDays, label: formatMinorAmount(row.priceMinor, market.minorUnitScale, row.currencyCode) }));
}

const NAMED_PRODUCT = /مم[يّ]*ز|vip|في\s+[اآ]ي\s+بي|روح\s+بي?ع/iu;

/** The SURFACE turn as the route stores it; a stop request rides beside the same message. */
function storedAdsTurn(campaign: AdsTurnOutcome) {
  return campaign.pendingStop
    ? { ...campaign.turn, result: { ...campaign.turn.result, query: { ...campaign.turn.result.query, adsPendingStop: campaign.pendingStop } } }
    : campaign.turn;
}

/**
 * The seller named no placement (or none is sold to a product here): they get the ready listing offer
 * with its price and payment instead of a spot nobody asked for.
 */
async function readyOffer(campaign: AdsTurnOutcome, actorId: string, market: Market) {
  const card = campaign.card;
  if (!card?.subject.id || card.campaignType === "STORE" || (card.slot.key && !campaign.slotSuggested)) return null;
  return (await import("./commerce-turn")).readyPromotionTurn({ actorId, market, listingId: card.subject.id });
}

export async function executeAdsAssistantTurn(input: { conversationId: string; message: string; market: Market; actorId?: string; /** Their own listing, already named (command-reader.ts). */ focusListingId?: string }) {
  if (!jassimAdsEnabled() || !input.actorId) return null;
  if (input.focusListingId) {
    const opened = await adsCampaignConversationTurn({ ...input, actorId: input.actorId, forced: { kind: "OPEN", campaignType: "PRODUCT" }, subjectId: input.focusListingId });
    return opened ? (await readyOffer(opened, input.actorId, input.market)) ?? storedAdsTurn(opened) : null;
  }
  // A product named by its own name (مميز، VIP، روح بيع لي) opens that product's prices, not a
  // campaign card that has no slot for it. Loaded here: the commerce turn is the larger module.
  if (NAMED_PRODUCT.test(input.message)) {
    const named = await (await import("./commerce-turn")).namedPromotionTurn({ ...input, actorId: input.actorId });
    if (named) return named;
  }
  // The campaign builder (draft → price → eligibility → card) runs on the conversation's own
  // stored state. It reads the catalog, the subject and the task snapshot on the server; the
  // sentence only names a choice. A refused turn changes nothing.
  // «أوقف كل الإعلانات» is about the ads the viewer sees, so the campaign builder never reads it.
  const all = parseAllAdsCommand(input.message);
  const campaign = all ? null : await adsCampaignConversationTurn({
    conversationId: input.conversationId,
    actorId: input.actorId,
    market: input.market,
    message: input.message,
  });
  if (campaign) return (await readyOffer(campaign, input.actorId, input.market)) ?? storedAdsTurn(campaign);
  const intent = adsIntent(input.message);
  if (!intent) return null;
  // The viewer's ad settings: the card and the sentence write the same rows, and neither can
  // change a campaign, a budget or another viewer's view.
  if (intent === "PREFERENCES") {
    const command = parsePreferenceCommand(input.message);
    if (command) await setAdPreferenceFor(input.actorId, command.placement, command.visible);
    const subscriber = all ? await hasPaidPlan(input.actorId, input.market.id) : false;
    if (all && subscriber) await setAllAdsFor(input.actorId, all.visible);
    const card = await preferenceCardFor(input.actorId, input.market.id);
    const prompt = all
      ? subscriber
        ? all.visible
          ? "شغّلت الإعلانات التي تظهر لك. الأنواع التي أخفيتها بنفسك تبقى مخفية."
          : "أوقفت كل الإعلانات التي تظهر لك، ولم تتغير حملاتك أنت. تستطيع تشغيلها متى شئت بقول «شغّل الإعلانات»."
        : "إيقاف كل الإعلانات بضغطة واحدة متاح لمشتركي Go وPro. ويمكنك إخفاء أي نوع من البطاقة أدناه."
      : command
      ? `${command.visible ? "أظهرت لك" : "أخفيت عنك"} ${AD_PLACEMENT_LABELS[command.placement]}. بقية الأنواع كما اخترتها، ولم تتغير أي حملة.`
      : `${card.title}: يمكنك إيقاف أو تشغيل كل نوع من الأنواع أدناه. اختر من البطاقة أو قل مثلًا «أخفِ الإعلان الجانبي».`;
    return {
      tool: "sellerListingManagement",
      version: 1,
      result: {
        kind: "SURFACE" as const,
        surface: "PROMOTION",
        resultSetId: randomUUID(),
        resourceIds: [] as string[],
        query: { kind: "ADS_PREFERENCES", ownerId: input.actorId, view: "PREFERENCES", card },
        listings: [] as [],
        prompt,
      },
    };
  }
  if (intent === "ADVICE") {
    const rows = await adsCatalogRows(input.market.id);
    const adviceInput = {
      rows,
      minorUnitScale: input.market.minorUnitScale,
      currencyCode: (input.market as { currencyCode?: string }).currencyCode ?? rows[0]?.currencyCode ?? "JOD",
    };
    // One shared sponsored shelf, four shapes: a question about one of the four types is answered by
    // that type's own card, priced from the same catalog rows.
    const shelf = answerShelfQuestion(input.message, adviceInput);
    if (shelf)
      return {
        tool: "sellerListingManagement",
        version: 1,
        result: {
          kind: "SURFACE" as const,
          surface: "PROMOTION",
          resultSetId: randomUUID(),
          resourceIds: [] as string[],
          query: { kind: "ADS_SHELF", ownerId: input.actorId, view: "SHELF", placement: shelf.placement, card: shelf.card },
          listings: [] as [],
          prompt: shelf.text,
        },
      };
    const card = optionsCard(adviceInput);
    const answer = answerCatalogQuestion(input.message, adviceInput);
    const prompt =
      answer?.text ??
      `${card.title}: هذه الأنواع والأسعار المعتمدة في سوقك. قل مثلًا «ما الفرق بين الإعلان الرئيسي وترويج منتج؟» أو «روّج منتجي» لنبدأ حملة.`;
    return {
      tool: "sellerListingManagement",
      version: 1,
      result: {
        kind: "SURFACE" as const,
        surface: "PROMOTION",
        resultSetId: randomUUID(),
        resourceIds: [] as string[],
        query: { kind: "ADS_ADVICE", ownerId: input.actorId, view: answer?.kind ?? "OPTIONS", card },
        listings: [] as [],
        prompt,
      },
    };
  }
  const context = { conversationId: input.conversationId, market: input.market, actorId: input.actorId };
  // The plan, store and results sentences are answered by the SURFACE campaign card (the older
  // CampaignBuilder cards were removed 2026-12-22; cards already stored keep rendering).
  if (intent === "STORE") {
    // «روّج لمتجري»: the SURFACE store card (store placements, catalog price), the same card as
    // «أريد أن أروج متجري»; without a published store it says so and changes nothing.
    const opened = await adsCampaignConversationTurn({ ...input, actorId: input.actorId, forced: { kind: "OPEN", campaignType: "STORE" } });
    if (opened) return storedAdsTurn(opened);
    return adsNoticeTurn(input.actorId, "تعذر فتح بطاقة حملة المتجر الآن. لم يتغير أي شيء.", "STORE_UNAVAILABLE");
  }
  if (intent === "REPORT") {
    const listed = await adsCampaignConversationTurn({ ...input, actorId: input.actorId, forced: { kind: "LIST_CAMPAIGNS", scope: "ALL" } });
    if (listed) return storedAdsTurn(listed);
  }
  const listings = await sellerAdsListings(input.actorId, input.market);
  if (!listings.length)
    return makeSellerContextResult(context, [], "لا توجد لديك إعلانات منشورة في هذا السوق بعد. انشر منتجك أولًا (قل «أبي أبيع …»)، ثم أساعدك في تسويقه.");
  const cards = await resolveCurrentOwnedListings(input.market, input.actorId, listings.map((item) => item.id));

  if (intent === "COPY") {
    const t = normalizeAdsText(input.message);
    const index = ORDINALS.find(([pattern]) => pattern.test(t))?.[1];
    const target = listings.length === 1 ? listings[0] : index !== undefined ? listings[index] : undefined;
    if (!target)
      return makeSellerContextResult(context, cards, `لأي إعلان أكتب النص؟ قل مثلًا «اكتب لي نص إعلاني للثاني».\n${listings.map((item, i) => `${i + 1}. «${item.title}»`).join("\n")}`);
    const drafts = adCopyDrafts(target);
    const prompt = [
      `مسودات نص إعلاني لـ«${target.title}» — من بيانات إعلانك فقط، راجعها قبل استخدامها:`,
      ...drafts.map((line, i) => `${i + 1}. ${line}`),
      "",
      "لم يُنشر أو يُدفع شيء. لترويجه داخل جاسم قل «روّج الإعلان» لترى الخطط والسعر قبل أي تأكيد.",
    ].join("\n");
    return makeSellerContextResult(context, cards.filter((card) => card.id === target.id), prompt, target.id);
  }

  if (intent === "REPORT") {
    const report = await sellerAdsReport(input.actorId, input.market);
    if (!report.length && !(await campaignResults(input.actorId, input.market).catch(() => [])).length)
      return makeSellerContextResult(context, cards, "لا توجد لديك حملات ترويج بنتائج مسجلة في هذا السوق بعد. قل «شو أروّج؟» لأقترح عليك من بيانات إعلاناتك.");
    return adsNoticeTurn(input.actorId, "تعذر عرض نتائج حملاتك الآن. قل «اعرض حملاتي» بعد قليل. لم يتغير أي شيء.", "UNAVAILABLE");
  }

  if (intent === "PLAN") {
    const t = normalizeAdsText(input.message);
    const index = ORDINALS.find(([pattern]) => pattern.test(t))?.[1];
    // A general «أريد زبائن أكثر» is the Go Sell service: the engine's own scoring over the
    // seller's listings and the aggregated waiting-buyer count, before any campaign card is opened.
    // A sentence that points at one listing («لهذا المنتج», «للثاني») keeps that listing's plan card.
    if (GROW.test(t) && index === undefined && !NAMES_ONE_LISTING.test(t)) {
      const plan = await goSellPlanFor({ sellerId: input.actorId, market: input.market });
      const card = {
        kind: "ADS_GO_SELL" as const,
        title: "جاسم روح بيع لي — فرص الطلب المجمّعة",
        threshold: plan.threshold,
        reason: plan.reason,
        ...(salesAgentEnabled() ? { salesAgent: true } : {}),
        items: plan.items.map((item) => ({
          listingId: item.listingId,
          title: item.title,
          rationaleAr: item.rationaleAr,
          aggregatedDemandBadge: item.aggregatedDemandBadge ?? null,
          waitingBuyers: item.waitingBuyers,
        })),
      };
      return {
        tool: "sellerListingManagement",
        version: 1,
        result: {
          kind: "SURFACE" as const,
          surface: "PROMOTION",
          resultSetId: randomUUID(),
          resourceIds: plan.items.map((item) => item.listingId),
          query: { kind: "ADS_GO_SELL", ownerId: input.actorId, view: "GO_SELL", threshold: plan.threshold, reason: plan.reason, card },
          listings: [] as [],
          prompt: goSellPrompt(plan, await demandPrices(input.market)),
        },
      };
    }
    const target = listings.length === 1
      ? listings[0]
      : index !== undefined
        ? listings[index]
        : await listingInView(input.conversationId, listings.map((item) => item.id)).then((id) => listings.find((item) => item.id === id));
    if (!target) {
      const asked = await makeSellerContextResult(context, cards, `أي منتج تريد ترويجه؟ افتح الإعلان أو قل «روّج للأول».\n${listings.map((item, i) => `${i + 1}. «${item.title}»`).join("\n")}`);
      // The list shown is this conversation's pending product choice, so «روّج للثاني» or «الإعلان
      // الثاني» in the next turn is read against it by the campaign card (whichever handler takes it).
      const adsSubjectPick = subjectPickRecord({ conversationId: input.conversationId, actorId: input.actorId, ids: listings.map((item) => item.id), campaignType: "PRODUCT" });
      return { ...asked, result: { ...asked.result, query: { ...asked.result.query, adsSubjectPick } } };
    }
    const quantity = t.match(SELL_STOCK)?.[1];
    const lead = quantity
      ? `خطة لبيع ${quantity} قطعة من «${target.title}» داخل جاسم. لا أعدك ببيع الكمية كلها؛ الترويج يزيد ظهور إعلانك فقط.`
      : `خطة ترويج «${target.title}» داخل جاسم.`;
    const opened = await adsCampaignConversationTurn({ ...input, actorId: input.actorId, forced: { kind: "OPEN", campaignType: "PRODUCT" }, subjectId: target.id });
    if (opened) {
      // A seller who names a quantity must hear, before any price, that a campaign does not sell it.
      const turn = (await readyOffer(opened, input.actorId, input.market)) ?? storedAdsTurn(opened);
      return quantity ? { ...turn, result: { ...turn.result, prompt: `${lead}\n${turn.result.prompt}` } } : turn;
    }
    return adsNoticeTurn(input.actorId, `${lead} تعذر فتح بطاقة الحملة الآن. لم يتغير أي شيء.`, "UNAVAILABLE");
  }

  const opportunities = adsOpportunities(listings);
  const prompt = opportunities.length
    ? ["هذه فرص تسويق من بيانات إعلاناتك في هذا السوق:", ...opportunities.map((item, i) => `${i + 1}. ${item.text}`), "", "أستطيع أن أكتب لك نصًا إعلانيًا («اكتب لي نص إعلاني للأول»)، أو أعرض خطط الترويج وأسعارها قبل أي تأكيد («روّج الإعلان»)."].join("\n")
    : "راجعت إعلاناتك: لا توجد فرصة واضحة الآن (لا طلبات تنبيه كافية، ولا ترويج ينتهي قريبًا). أستطيع كتابة نص إعلاني لأي منتج أو عرض خطط الترويج.";
  return makeSellerContextResult(context, cards, prompt);
}
