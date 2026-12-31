import { randomUUID } from "node:crypto";
import {
  UniversalCardsPayloadSchema,
  type UniversalCard,
} from "@workspace/api-zod/connect";
import type { ToolResult } from "../ai/tool-registry";
import { consumeRateLimit } from "../lib/auth-rate-limiter";
import {
  CloudflareDomainProvider,
  normalizeDomain,
  searchDomains,
  type DomainSearchProvider,
} from "./domains";
import { connectError } from "./provider-registry";
import { assertMarketLegalCapability } from "../lib/d16-readiness";
import { connectBusinessesNamed, connectSearchPlusEnabled, discoverConnectCatalog, searchTokens, type ConnectMarket } from "./partners";

export function isDomainSearchIntent(message: string): boolean {
  const text = message.normalize("NFKC");
  const domainTopic =
    /(?:دومين(?:ات)?|اسم\s+نطاق|تسجيل\s+نطاق|شراء\s+نطاق|\bdomains?\b)/iu.test(
      text,
    );
  const requested =
    /(?:أريد|اريد|أبي|ابي|ابغى|بدي|ابحث|اعثر|سجل|تسجيل|اشتر|أرخص|ارخص|متاح|متوفر|availability|register|buy|find|search|cheapest)/iu.test(
      text,
    );
  return domainTopic && requested;
}
export function configuredDomainProviders(
  env: NodeJS.ProcessEnv = process.env,
): DomainSearchProvider[] {
  // Dedicated read-only configuration only: never borrow an unrelated service token.
  if (
    env.DINAR_CONNECT_DOMAIN_DISCOVERY_ENABLED !== "true" ||
    !env.DINAR_CONNECT_CLOUDFLARE_ACCOUNT_ID ||
    !env.DINAR_CONNECT_CLOUDFLARE_TOKEN
  )
    return [];
  // Live network activation is a separate operator decision. This implementation phase
  // enables only the documented sandbox discovery methods when explicitly configured.
  if (env.DINAR_CONNECT_CLOUDFLARE_MODE !== "SANDBOX") return [];
  return [
    new CloudflareDomainProvider({
      accountId: env.DINAR_CONNECT_CLOUDFLARE_ACCOUNT_ID,
      token: env.DINAR_CONNECT_CLOUDFLARE_TOKEN,
      mode: "SANDBOX",
    }),
  ];
}
export async function executeConnectReadTurn(input: {
  message: string;
  actorId?: string;
  market?: ConnectMarket;
  providers?: DomainSearchProvider[];
  /** A step of a running plan: without an explicit domain, the model (with the plan's context) decides. */
  deferWithoutDomain?: boolean;
}): Promise<{ tool: string; version: number; result: ToolResult } | null> {
  // Explicit partner search only. Ordinary marketplace requests keep their existing route.
  const partnerSearch =
    /^(?:دينار[،,\s]+)?(?:ابحث|أبحث|اعثر)\s+(?:لدى|عند)\s+الشركاء\s+(?:عن\s+)?(.{1,120})$/u.exec(
      input.message.trim(),
    );
  if (partnerSearch && input.market)
    return connectPartnerSearchTurn(input.market, partnerSearch[1]!);
  // Search S2: «ابحث في منتجات X» / «ابحث عند X عن Y», only when X is a connected business here.
  if (input.market && connectSearchPlusEnabled()) {
    const named = businessSearchOf(input.message);
    if (named) {
      const businesses = await connectBusinessesNamed(input.market.id, named.business);
      if (businesses.length) {
        const turn = await connectBusinessSearchTurn(input.market, businesses, named.query, named.deals);
        // A deals question that the connected business cannot answer goes on to the ordinary route
        // (marketplace, and the web search where the owner enabled it), instead of stopping here.
        if (!named.deals || (turn.result.universalCards?.cards.length ?? 0) > 0) return turn;
      }
    }
    // Search S3: «من عنده عروض على المطاعم»; with no connected deal, the marketplace answers.
    const topic = dealTopicOf(input.message);
    if (topic) {
      const turn = await connectDealsTurn(input.market, topic);
      if (turn) return turn;
    }
  }
  if (!isDomainSearchIntent(input.message)) return null;
  // A domain token has a label, a dot and a label («myshop.com»), not a word ending a sentence
  // («قهوة.»). Without one, a long multi-goal request («افتح مشروع… اسم… دومين… مصمم») belongs to
  // the planner and the model; only a short «أبي دومين» gets the deterministic clarification.
  const raw = input.message
    .split(/\s+/u)
    .map((part) => part.replace(/^[«»"“”`]+|[«»"“”،,؟?!؛;`.。．｡]+$/gu, ""))
    .find((part) => /^[^\s.。．｡]+[.。．｡][^\s.。．｡]{2,}/u.test(part));
  if (!raw && (input.deferWithoutDomain || input.message.trim().split(/\s+/u).length > 6)) return null;
  return connectDomainSearchTurn({
    ...(raw ? { raw } : {}),
    ...(input.actorId ? { actorId: input.actorId } : {}),
    ...(input.market ? { market: input.market } : {}),
    ...(input.providers ? { providers: input.providers } : {}),
  });
}

/** Partner catalog discovery, shared by the explicit phrase and the model tool. Read only. */
export async function connectPartnerSearchTurn(
  market: ConnectMarket,
  query: string,
): Promise<{ tool: string; version: number; result: ToolResult }> {
    const payload = await discoverConnectCatalog(market, query.slice(0, 120));
    return {
      tool: "searchConnectCatalog",
      version: 1,
      result: {
        kind: "SURFACE",
        surface: "CONNECT_RESULTS",
        resultSetId: randomUUID(),
        universalCards: payload,
        ...(await publicBasketFlag(payload)),
        ...(await connectPickFlag(payload)),
        ...(await import("./store-card")).connectStoreCardFlag(payload),
        prompt: payload.cards.length
          ? "هذه عروض الشركاء المتاحة. الشراء والدفع خارج جاسم."
          : "لا توجد عروض شركاء معتمدة مطابقة حاليًا؛ لم أختلق عروضًا أو أسعارًا.",
        query: { kind: "CONNECT", universalCards: payload },
        listings: [],
      },
    };
}

/**
 * Domain availability lookup, shared by the deterministic phrase route and the model tool.
 * Read only: it never registers a domain, creates an order or a commission.
 */
export async function connectDomainSearchTurn(input: {
  raw?: string;
  actorId?: string;
  market?: ConnectMarket;
  providers?: DomainSearchProvider[];
}): Promise<{ tool: string; version: number; result: ToolResult }> {
  if (input.market)
    await assertMarketLegalCapability(input.market.id, "BROWSING");
  const raw = input.raw;
  const clarify = (prompt: string) => ({
    tool: "searchDomains",
    version: 1,
    result: {
      kind: "SURFACE" as const,
      surface: "CLARIFY",
      prompt,
      query: {},
      listings: [],
    },
  });
  if (!raw)
    return clarify(
      "اكتب اسم النطاق الذي تريد التحقق منه، مثل myshop.com. البحث لا يسجّل نطاقًا ولا ينشئ طلبًا في جاسم.",
    );
  let domain: string;
  try {
    domain = normalizeDomain(raw);
  } catch {
    return clarify(
      "اكتب اسم نطاق صالحًا فقط، دون رابط أو مسار أو بيانات دخول. لم يُرسل طلب تسجيل.",
    );
  }
  if (input.actorId) {
    const limited = await consumeRateLimit(
      [{ scope: "connect-domain-actor", value: input.actorId }],
      60,
      10,
    );
    if (limited)
      throw connectError(
        429,
        "RATE_LIMITED",
        "طلبات بحث كثيرة؛ انتظر قليلًا قبل إعادة البحث.",
      );
  }
  const offers = await searchDomains(
    domain,
    input.providers ?? configuredDomainProviders(),
  );
  const cards: UniversalCard[] = offers.map((offer) => ({
    version: 1,
    id: offer.action.targetId,
    kind: "DOMAIN_REGISTRATION",
    commerceMode: "EXTERNAL_REFERRAL",
    providerId: offer.providerId,
    title: offer.domain.slice(0, 180),
    description: `بحث النطاق لدى ${offer.providerName}`,
    sourceLabel: offer.source,
    facts: [
      { label: "النطاق", value: offer.domain, source: "INTERNAL_RECORD" },
      {
        label: "المزوّد",
        value: offer.providerName,
        source: "PROVIDER_RECORD",
      },
    ],
    price: offer.registrationPrice,
    availability: offer.availability,
    checkedAt: offer.lastCheckedAt,
    domain: offer,
    externalActions: [offer.action],
    disclosure:
      "التسجيل والدفع خارج جاسم. لا توجد علاقة عمولة مُعلنة مع هذا المزوّد، ولا يُنشأ طلب داخلي من هذا الرابط.",
  }));
  const payload = UniversalCardsPayloadSchema.parse({
    version: 1,
    cards,
    note: "الأسعار والتوفر تخص وقت الفحص فقط. القيم غير المتحققة تبقى غير معروفة؛ فتح المزوّد لا يعني تسجيل النطاق أو دفع قيمته.",
    comparisonNote:
      "قارن تكلفة السنة الأولى والتجديد كلًا على حدة وبالعملة نفسها. لا يمكن إعلان الأرخص بين مزوّدين ما دامت بعض الأسعار غير معروفة، ولا تُحوَّل العملات تلقائيًا.",
  });
  return {
    tool: "searchDomains",
    version: 1,
    result: {
      kind: "SURFACE",
      surface: "CONNECT_RESULTS",
      resultSetId: randomUUID(),
      universalCards: payload,
      prompt: `هذه خيارات البحث عن ${domain}. لن أشتري أو أسجّل النطاق تلقائيًا؛ الروابط تفتح البحث لدى المزوّد خارج جاسم.`,
      query: { kind: "CONNECT", universalCards: payload },
      listings: [],
    },
  };
}

// ─── Search S2: one business's offers ───────────────────────────────────────────────────────────────

const LEAD = String.raw`^(?:(?:جاسم|دينار)[،,\s]+)?`;
const BUSINESS_PRODUCTS = new RegExp(`${LEAD}(?:ابحث|أبحث|دور|دوّر|اعرض|ورني|وريني|ابي|أبي)\\s+(?:لي\\s+)?(?:في\\s+|عن\\s+)?(?:منتجات|خدمات|عروض|بضاعه|بضاعة)\\s+(.{2,60}?)(?:\\s+(?:عن|على)\\s+(.{2,80}?))?\\s*[؟?.!]*$`, "u");
const BUSINESS_QUERY = new RegExp(`${LEAD}(?:ابحث|أبحث|دور|دوّر)\\s+(?:في|عند|لدى)\\s+(.{2,60}?)\\s+عن\\s+(.{2,80}?)\\s*[؟?.!]*$`, "u");

// «هل مطعم X عنده عروض؟» / «X فيه خصم على التوصيل؟»: a question about one named business's deals.
const BUSINESS_HAS_DEALS = new RegExp(`${LEAD}(?:هل\\s+)?(.{2,60}?)\\s+(?:عنده|عندها|عندهم|فيه|فيها|يقدم|تقدم|يقدّم|تقدّم)\\s+(?:عروض|خصومات|خصم|خصما|خصماً|تخفيضات|تخفيض)(?:\\s+(?:على|علي|في)\\s+(.{2,80}?))?\\s*[؟?.!]*$`, "u");
const ASKS_WHO = /^(?:مين|من|منو|اي|أي|ايش|وش|شو|ماهي|ما\s+هي|وين)(?:\s|$)/u;
/** Pure: the business named and what is searched for in it, if the message asks that. */
export function businessSearchOf(message: string): { business: string; query: string; deals: boolean } | null {
  const text = message.trim();
  const products = BUSINESS_PRODUCTS.exec(text);
  if (products) return { business: products[1]!.trim(), query: (products[2] ?? "").trim(), deals: /(?:عروض|خصومات)/u.test(text.slice(0, products.index + products[0].indexOf(products[1]!))) };
  const hasDeals = BUSINESS_HAS_DEALS.exec(text);
  if (hasDeals && !ASKS_WHO.test(hasDeals[1]!.trim())) return { business: hasDeals[1]!.trim(), query: (hasDeals[2] ?? "").trim(), deals: true };
  const scoped = BUSINESS_QUERY.exec(text);
  if (scoped && !/^(?:السوق|دينار|جاسم|الشركاء|الانترنت|النت)$/u.test(scoped[1]!.trim())) return { business: scoped[1]!.trim(), query: scoped[2]!.trim(), deals: false };
  return null;
}

// ─── Search S4: connected businesses beside ordinary marketplace results ─────────────────────────────

export function connectUnifiedSearchEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_UNIFIED_SEARCH?.trim().toLowerCase() === "true";
}
/**
 * The connected businesses' published offers for an ordinary search, at most four, or null.
 * They are separate external cards with their own result set: never mixed into DINAR listings,
 * never in the cart, and the purchase happens at the business.
 */
export async function unifiedConnectCards(market: ConnectMarket, search: unknown) {
  if (!connectUnifiedSearchEnabled() || typeof search !== "string") return null;
  const query = search.trim().slice(0, 120);
  if (searchTokens(query).length === 0) return null;
  const payload = await discoverConnectCatalog(market, query, { folded: true });
  if (!payload.cards.length) return null;
  return {
    ...payload,
    cards: payload.cards.slice(0, 4),
    note: "من نشاطات مربوطة خارج دينار: البيانات من مصدر النشاط مع وقت الفحص، والشراء والدفع لديه، ولا تدخل سلة دينار.",
  };
}

/**
 * Pure: what a deals question is about («مين عنده عروض على المطاعم» → «المطاعم», «هل مطعم X عنده
 * عروض؟» → «مطعم X»), or null when the message is not a deals question.
 */
export function dealsQuestionTopic(message: string): string | null {
  const named = businessSearchOf(message);
  if (named?.deals) return (named.query || named.business).slice(0, 80);
  return dealTopicOf(message);
}

// ─── Search S3: who has deals on … ──────────────────────────────────────────────────────────────────

const DEAL_TOPIC = /(?:عروض|خصومات|خصماً|خصما|خصم|تخفيضات|تخفيض|تنزيلات)\s+(?:على|علي|عل|في|ب)?\s*(.{2,60}?)\s*[؟?.!]*$/u;
/** Pure: what the person wants deals on, for a short question about deals. */
export function dealTopicOf(message: string): string | null {
  const text = message.trim();
  if (text.split(/\s+/u).length > 10) return null;
  const match = DEAL_TOPIC.exec(text);
  if (!match) return null;
  const topic = match[1]!.trim();
  return /^(?:اليوم|الحين|الآن|الان|هنا|عندكم|موجوده|موجودة)$/u.test(topic) ? null : topic;
}

export async function connectDealsTurn(market: ConnectMarket, topic: string): Promise<{ tool: string; version: number; result: ToolResult } | null> {
  const payload = await discoverConnectCatalog(market, topic.slice(0, 60), { dealsOnly: true });
  if (!payload.cards.length) return null;
  const sources = [...new Set(payload.cards.map((card) => String(card.sourceLabel ?? "").split(" — ")[0]))].filter(Boolean).slice(0, 4);
  return {
    tool: "searchConnectCatalog",
    version: 1,
    result: {
      kind: "SURFACE",
      surface: "CONNECT_RESULTS",
      resultSetId: randomUUID(),
      universalCards: payload,
      ...(await connectPickFlag(payload)),
      ...(await import("./store-card")).connectStoreCardFlag(payload),
      prompt: `هذه عروض «${topic.slice(0, 60)}» لدى النشاطات المربوطة (${sources.map((name) => `«${name.slice(0, 40)}»`).join("، ")}) كما أعلنتها هي في مصدرها، مع آخر وقت فحص. الشراء والدفع لدى النشاط نفسه.`,
      query: { kind: "CONNECT", universalCards: payload },
      listings: [],
    },
  };
}

export async function connectBusinessSearchTurn(market: ConnectMarket, businesses: { id: string; name: string }[], query: string, deals = false): Promise<{ tool: string; version: number; result: ToolResult }> {
  const payload = await discoverConnectCatalog(market, query.slice(0, 120), { businessIds: businesses.map((item) => item.id), dealsOnly: deals });
  const names = businesses.slice(0, 3).map((item) => `«${item.name.slice(0, 60)}»`).join("، ");
  return {
    tool: "searchConnectCatalog",
    version: 1,
    result: {
      kind: "SURFACE",
      surface: "CONNECT_RESULTS",
      resultSetId: randomUUID(),
      universalCards: payload,
      ...(await connectPickFlag(payload)),
      ...(await import("./store-card")).connectStoreCardFlag(payload),
      prompt: payload.cards.length
        ? `هذه ${deals ? "عروض" : query ? `نتائج «${query.slice(0, 60)}» لدى` : "منتجات وخدمات"}${deals ? " لدى" : ""} ${names} كما قرأها جاسم من مصدرها. الشراء والدفع لدى النشاط نفسه.`
        : `لا توجد لدى ${names} ${deals ? "عروض سارية" : "عروض معتمدة"}${query ? ` تطابق «${query.slice(0, 60)}»` : ""} حاليًا؛ لم أختلق عروضًا أو أسعارًا.`,
      query: { kind: "CONNECT", universalCards: payload },
      listings: [],
    },
  };
}

/** Buy window (DINAR_CONNECT_BUY_WINDOW): tells the chat it may offer a one-tap basket for unverified stores. */
/** «اختر هذا» buttons on Connect cards (DINAR_CONNECT_PICK). */
export async function connectPickFlag(payload: { cards: unknown[] }) {
  const { connectPickEnabled } = await import("./pick");
  return connectPickEnabled() && payload.cards.length ? { connectPick: true as const } : {};
}

export async function publicBasketFlag(payload: { cards: { providerId?: string }[] }) {
  const { connectBuyWindowEnabled, isPublicCatalogCard } = await import("./public-catalog");
  return connectBuyWindowEnabled() && payload.cards.some((card) => isPublicCatalogCard(card.providerId)) ? { publicBasket: true } : {};
}
