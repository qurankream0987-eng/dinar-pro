/**
 * Jassim Connect through the one conversation: a merchant's own-store requests that the generic
 * routes misread («موقعي» = my *website* here, not my location; «أبيع منتجات متجري عندك» is the
 * connected catalog, not one new item).
 *
 *   «استورد منتجات موقعي» / «أبي أبيع منتجات متجري عندك» → the connected catalog with each
 *       product's import readiness (verified price, currency, freshness, mode). Nothing is
 *       imported from words: the owner confirms each product in the card, with their own photo,
 *       stock and location (connect/catalog-import.ts).
 *   «خل الشراء من موقعي» → the current mode and what external purchase still needs. The mode is
 *       changed only by the owner's save in the card, never from model text.
 *   «كتالوج كونكت», «وضع المشاركة», «اتفاقيات كونكت», «تقارير كونكت», «فريق كونكت» → the business
 *       card on that section. The message holds the section's name only; the card reads the
 *       signed-in account's own records live.
 *
 *   «روّج منتجات موقعي» / «روّج بطاقة موقعي 2» → the business's Connect cards that may be promoted
 *       (PR-4b, option A: they stay external), then the existing placement plan card for one of them.
 *   «ملف قدرات نشاطي» / «وش يقدم نشاطي في كونكت» → the G1 capability profile: what the business
 *       offers from its authorized tools and with which inputs, and the kind hint the owner confirms
 *       or changes («نوع نشاطي توصيل»). The hint is display only and grants nothing.
 *   «اعرض الطلبات المفتوحة» → the open manual-link requests of the owner's business, each with the
 *       link to forward to it (Connect PR-4: a card in the conversation, never a dashboard).
 *
 * Read-only, deterministic, owner-scoped; never asks for a password or a store login.
 */
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import { businessProfiles, connectOffers, connectPartners, connectSites, db } from "@workspace/db";
import { CONNECT_EXTERNAL_PURCHASE_MODES, CONNECT_INTERNAL_SALE_MODES, type ConnectParticipationMode } from "@workspace/api-zod/connect-platform";
import { linkFlowReady, linkIntroSurface, serviceIntroSurface } from "../connect/link-flow";
import { partnerView } from "../connect/partners";
import { connectAccess, connectEnabled, CONNECT_TRIAL_ENDED_MESSAGE, markConnectTrialEndedNotice, startConnectTrial } from "../connect/access-gate";
import { previewConnectImport } from "../connect/catalog-import";
import { MANUAL_STATUS_TEXT, ownerManualRequests } from "../connect/manual-link";
import { normalizeSearch } from "./search-context";
import { connectCapabilityProfile, CONNECT_KIND_HINTS, KIND_LABELS, setConnectKindHint, SLOT_LABELS, type ConnectKindHint } from "../connect/capability-profile";
import type { ToolResult } from "./tool-registry";
import type { marketFor } from "../lib/markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Turn = { tool: string; version: 1; result: ToolResult };

const OWN_STORE = String.raw`(?:موقعي|متجري|متجري\s+الالكتروني|كتالوجي)`;
const IMPORT = new RegExp(String.raw`^(?:جاسم\s+)?(?:(?:ابي|ابغى|اريد|بدي)\s+)?(?:استورد|استيراد|انقل|اسحب|جيب|ضيف|اضف)\s+(?:لي\s+)?(?:كل\s+)?(?:منتجات|بضاعه|كتالوج)\s*${OWN_STORE}|^(?:جاسم\s+)?(?:ابي|ابغى|اريد|بدي)\s+(?:ان\s+)?ابيع\s+(?:كل\s+)?(?:منتجات|بضاعه)\s+${OWN_STORE}\s+(?:عندك|عندكم|في\s+جاسم|داخل\s+جاسم|هنا)`, "u");
const EXTERNAL = new RegExp(String.raw`^(?:جاسم\s+)?(?:خل|خلي|اجعل|خله|ابي|ابغى|اريد)\s+(?:ال)?شراء\s+(?:يكون\s+)?(?:من|في|عبر|على)\s+${OWN_STORE}`, "u");

const MANUAL_REQUESTS = /^(?:جاسم\s+)?(?:اعرض|عرض|ورني|وريني|شوف|اظهر|ما هي|وش|ايش|شو)?\s*(?:لي\s+)?(?:ال)?(?:طلبات|روابط)\s+(?:ال)?(?:مفتوح[هة]|الربط اليدوي|اليدوي[هة]|النشاط|كونكت)/u;
const PROMOTE = new RegExp(String.raw`^(?:جاسم\s+)?(?:(?:ابي|ابغى|اريد|بدي)\s+)?(?:روج|اروج|ترويج|اعلن|اعلان)\s+(?:لي\s+)?(?:ل)?(?:منتجات|بطاقات|بطاق[هة]|منتج)\s*${OWN_STORE}(?:\s+(\d{1,2}))?$|^(?:جاسم\s+)?(?:روج|ترويج)\s+(?:بطاقات|بطاق[هة])\s+(?:كونكت|connect)(?:\s+(\d{1,2}))?$`, "iu");
const CONNECT_NAME = /(?:كونكت|كونيكت|connect)/iu;
const JOIN_VERB = /(?:^|\s)(?:اريد|ابي|ابغي|ابغى|بدي|ودي|فعل|فعلي|شغل|شغلي|اطلب|اربط|اربطني|جرب|جربني|ابدا|ابدأ|اشترك|اشتراك|افتح لي|اعطني|عطني)(?:\s|$)/u;

/** «عندي شركة توصيل وأريد أربطها»: linking a company's system. «سجّل شركة توصيل باسم …» stays with driver-turn.ts. */
const SERVICE_COMPANY = /(?:^|\s)(?:ل|ب)?(?:شرك[هة]|شركتي|مكتب|مكتبي)\s+(?:(?:لل|ال)?(?:توصيل|شحن|نقل|طرود|خدمات)|لتوصيل|لشحن)/u;
const SERVICE_VERB = /(?:^|\s)و?(?:ا?ربط|اربطها|نربطها?|ربطها?)(?:\s|$)/u;
/** «خدمات شركتي», «أضف خدمة لشركتي»: the company's own services card (its key, its tools, what it opens to customers). */
const SERVICES = /^(?:جاسم\s+)?(?:(?:اريد|ابي|ابغي|ابغى|بدي)\s+)?(?:(?:اعرض|افتح|ادر|ادار[هة]|اربط|وريني)\s+(?:لي\s+)?)?(?:(?:خدمات|نظام|ادوات)\s+(?:شركتي|مكتبي)|(?:اضف|اضاف[هة]|ضيف)\s+خدم[هة]\s+(?:ل|الى\s+)(?:شركتي|مكتبي))(?:\s+(?:في|على|ب|مع)\s*(?:جاسم|كونكت|جاسم كونكت))?$/u;
export function connectServiceIntent(message: string): boolean {
  const text = normalizeSearch(message).replace(/[؟?!.،,]/gu, " ").replace(/\s+/g, " ").trim();
  return SERVICES.test(text) || text.length < 90 && SERVICE_COMPANY.test(text) && SERVICE_VERB.test(text) && !/سا[يئ]ق/u.test(text);
}

/** «اربط متجري», «أريد ربط متجري»: the owner's own store without its address yet; with an address it is a link to read. */
const LINK_OWN = /^(?:جاسم\s+)?(?:(?:اريد|ابي|ابغي|ابغى|بدي|ودي|حاب|كيف)\s+(?:ان\s+)?)?(?:ا?ربط|اربطلي|اوصل|وصل)\s+(?:لي\s+)?(?:متجري|موقعي|محلي|نشاطي)(?:\s+(?:الالكتروني|عندك|عندكم|معك|معكم|بجاسم|مع جاسم|في جاسم))*$/u;

/** «أريد جاسم كونكت», «فعّل لي كونكت», «اربط نشاطي بكونكت»: the account asks Jassim for Connect. */
export function connectJoinIntent(message: string): boolean {
  const text = normalizeSearch(message).replace(/[؟?!.،,]/gu, " ").replace(/\s+/g, " ").trim();
  if (connectServiceIntent(message) || LINK_OWN.test(text)) return true;
  return CONNECT_NAME.test(text) && JOIN_VERB.test(text) && !/(?:ما هو|شو هو|ايش هو|وش هو|ماذا|كيف يعمل|ما الفرق)/u.test(text);
}

/** The business card's sections and the words that open each. */
const NAMED_STORE = String.raw`(?:كونكت|كونيكت|connect|متجري|موقعي|نشاطي|شركتي)`;
const OPEN_VERB = String.raw`^(?:جاسم\s+)?(?:(?:اريد|ابي|ابغي|ابغى|بدي)\s+)?(?:(?:اعرض|افتح|وريني|ادر|ادار[هة]|شوف|هات)\s+(?:لي\s+)?)?`;
const STORE_SECTIONS: [RegExp, ConnectStoreSection][] = [
  [new RegExp(String.raw`${OPEN_VERB}(?:(?:اربط|زامن|حدث)\s+)?كتالوج\s+${NAMED_STORE}$`, "iu"), "CATALOG"],
  [new RegExp(String.raw`${OPEN_VERB}(?:(?:غير|تغيير|بدل|اختر)\s+)?(?:وضع|طريق[هة])\s+(?:ال)?مشارك[هة](?:\s+(?:في\s+)?${NAMED_STORE})?$`, "iu"), "MODE"],
  [new RegExp(String.raw`${OPEN_VERB}(?:اتفاقيات|اتفاقات|اتفاقي[هة]|اتفاق)\s+(?:العمول[هة]\s+)?(?:كونكت|كونيكت|connect)$|${OPEN_VERB}(?:اتفاقيات|اتفاقي[هة])\s+العمول[هة]$`, "iu"), "AGREEMENTS"],
  [new RegExp(String.raw`${OPEN_VERB}(?:تقارير|تقرير)\s+(?:كونكت|كونيكت|connect)$`, "iu"), "REPORTS"],
  [new RegExp(String.raw`${OPEN_VERB}(?:صلاحيات\s+)?فريق\s+${NAMED_STORE}$`, "iu"), "TEAM"],
];
export type ConnectStoreSection = "CATALOG" | "MODE" | "AGREEMENTS" | "REPORTS" | "TEAM";
export function connectStoreSection(message: string): ConnectStoreSection | undefined {
  const text = normalizeSearch(message).replace(/[؟?!.،,]/gu, " ").replace(/\s+/g, " ").trim();
  return STORE_SECTIONS.find(([pattern]) => pattern.test(text))?.[1];
}
const SECTION_PROMPT: Record<ConnectStoreSection, string> = {
  CATALOG: "هذا كتالوج متجرك: انشر منه ما تريد بيعه داخل جاسم، أو أضف مصدرًا يُقرأ منه.",
  MODE: "هنا تختار أين يشتري زبائنك: من موقعك، أو داخل جاسم، أو كليهما.",
  AGREEMENTS: "هذه اتفاقيات العمولة المعروضة على نشاطك. لا تسري نسخة قبل قبولك لها.",
  REPORTS: "هذه تقارير نشاطك من جاسم كونكت.",
  TEAM: "هنا تحدد ما يراه فريقك من كونكت، للقراءة فقط.",
};
/** The answer carries the card, opened on one section. */
const withStoreCard = (turn: Turn, section: ConnectStoreSection): Turn => {
  const result = turn.result as Turn["result"] & { advice?: object };
  return { ...turn, result: { ...result, advice: { ...result.advice, connectStore: section } } as ToolResult };
};

const PROFILE = /(?:ملف\s+(?:ال)?قدرات|قدرات\s+نشاطي|(?:وش|ايش|ماذا|شو)\s+يقدم\s+نشاطي)/u;
const KIND_SET = /^(?:جاسم\s+)?(?:نوع|تصنيف)\s+نشاطي\s+(?:هو\s+)?(.+)$/u;
const KIND_WORDS: [RegExp, ConnectKindHint][] = [
  [/توصيل|شحن/u, "DELIVERY"],
  [/نقل\s+(?:ال)?اشخاص|تاكسي|ركاب/u, "RIDE"],
  [/مطعم|طعام|اكل|مقه[ىي]/u, "FOOD"],
  [/حجوزات|حجز|مواعيد|موعد/u, "BOOKING"],
  [/متجر|بيع/u, "RETAIL"],
  [/خدمات|خدم[هة]/u, "SERVICE"],
  [/اخر[ىي]|غير ذلك/u, "OTHER"],
];
/** «نوع نشاطي توصيل» → DELIVERY; null when the words name no known kind. */
export function kindFromWords(message: string): ConnectKindHint | null | undefined {
  const text = normalizeSearch(message).replace(/[؟?!.،,]/gu, " ").replace(/\s+/g, " ").trim();
  const match = KIND_SET.exec(text);
  if (!match) return undefined;
  for (const [pattern, kind] of KIND_WORDS) if (pattern.test(match[1]!)) return kind;
  return null;
}

export function connectMerchantIntent(message: string): "IMPORT" | "EXTERNAL" | "JOIN" | "MANUAL_REQUESTS" | "PROMOTE" | "PROFILE" | "KIND" | undefined {
  const text = normalizeSearch(message).replace(/[؟?!.،,]/gu, " ").replace(/\s+/g, " ").trim();
  if (KIND_SET.test(text)) return "KIND";
  if (PROFILE.test(text)) return "PROFILE";
  if (MANUAL_REQUESTS.test(text)) return "MANUAL_REQUESTS";
  if (PROMOTE.test(text)) return "PROMOTE";
  if (IMPORT.test(text)) return "IMPORT";
  if (EXTERNAL.test(text)) return "EXTERNAL";
  // «اربط متجري» from an account is the store-connection review (provider-turn), a command of its own.
  if (connectJoinIntent(message) && !(LINK_OWN.test(text) && /متجري|محلي/u.test(text))) return "JOIN";
  return undefined;
}

const dayLabel = (date: Date) => date.toLocaleDateString("ar-u-nu-latn", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** The account owns a business here with a site whose ownership is proven now. */
async function ownsProvenSite(actorId: string, marketId: string): Promise<boolean> {
  const [row] = await db.select({ id: connectSites.id }).from(connectSites)
    .innerJoin(connectPartners, eq(connectPartners.id, connectSites.partnerId))
    .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
    .where(and(eq(businessProfiles.ownerUserId, actorId), eq(connectPartners.marketId, marketId), eq(connectSites.status, "VERIFIED"))).limit(1);
  return Boolean(row);
}

/**
 * The account asks Jassim for Connect (owner decision 2026-12-22): a signed-in account without
 * Go/Pro gets its one three-day trial now; a guest is asked to register; a finished trial is told
 * to subscribe. The trial is written once per account; nothing else is created or charged.
 */
export async function connectJoinTurn(input: { actorId?: string; market: Market; message?: string }): Promise<Turn> {
  const service = Boolean(input.message && connectServiceIntent(input.message));
  const proven = service && Boolean(input.actorId) && (await ownsProvenSite(input.actorId!, input.market.id));
  const inChat = !service && linkFlowReady();
  // The card with the link field comes with the answer. A bare link sent next is read as that link; any other message is ordinary talk.
  const withLinkCard = (turn: Turn): Turn => {
    if (service) {
      const result = turn.result as Turn["result"] & { advice?: object };
      // A company whose site is proven works in the services card; before that its first step is the site's link.
      return { ...turn, result: { ...result, ...(proven
        ? { advice: { ...result.advice, connectServices: true } }
        : { advice: { ...result.advice, ...(linkFlowReady() ? { linkAwaitingUrl: true } : {}) }, displaySurface: serviceIntroSurface() }) } as ToolResult };
    }
    if (!inChat) return turn;
    const result = turn.result as Turn["result"] & { advice?: object };
    return { ...turn, result: { ...result, advice: { ...result.advice, linkAwaitingUrl: true }, displaySurface: linkIntroSurface() } as ToolResult };
  };
  if (!input.actorId) return advice("سجّل حسابًا في جاسم أولًا، ثم اطلب مني جاسم كونكت لتحصل على تجربة مجانية ثلاثة أيام. لم يُنشأ شيء.");
  const before = await connectAccess(input.actorId, input.market);
  const open = proven ? "من هذه البطاقة تضيف خدمات شركتك، وتحفظ مفتاح نظامك، وتختار ما تفتحه للزبائن." : service ? "ابدأ برابط موقع شركتك، وبعد موافقتك واعتمادها يقترحها جاسم على من يحتاج خدمتها." : inChat ? "ضع رابط متجرك في البطاقة لأفحصه، أو أكمل حديثك معي في أي شيء." : "افتح صفحة «جاسم كونكت» لتضيف نشاطك وتربط نظامك.";
  if (before.via === "GATE_OFF") return withLinkCard(advice(`جاسم كونكت مفتوح لحسابك الآن. ${open}`));
  if (before.via === "PLAN") return withLinkCard(advice(`اشتراكك في جاسم جو أو جاسم برو يشمل جاسم كونكت. ${open}`));
  if (before.via === "TRIAL") return withLinkCard(advice(`تجربتك المجانية لجاسم كونكت مستمرة حتى ${dayLabel(before.endsAt)}. ${open}`));
  if (before.via === "TRIAL_ENDED") {
    await markConnectTrialEndedNotice(input.actorId);
    return advice(CONNECT_TRIAL_ENDED_MESSAGE);
  }
  const trial = await startConnectTrial(input.actorId);
  if (!trial.created) return connectJoinTurn(input);
  return withLinkCard(advice(
    `بدأت تجربتك المجانية لجاسم كونكت: ثلاثة أيام حتى ${dayLabel(trial.endsAt)}. ${open} بعد انتهائها يتوقف الربط مؤقتًا وتبقى بياناتك، ويعود فورًا حين تشترك في جاسم جو أو جاسم برو. التجربة مرة واحدة لكل حساب، ولم يُخصم أي مبلغ.`,
  ));
}

const advice = (prompt: string, options?: { label: string; message: string }[]): Turn => ({
  tool: "connectMerchant",
  version: 1,
  result: { kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query: {}, listings: [], prompt, advice: { kind: "CLARIFICATION_REQUIRED", scope: "DINAR_INTERNAL", topic: "CONNECT", ...(options ? { options } : {}) } } as ToolResult,
});

/** The G1 card: what the business offers through Connect, and the kind hint to confirm or change. */
async function profileTurn(partnerId: string, lead?: string): Promise<Turn> {
  const profile = await connectCapabilityProfile(partnerId);
  if (!profile) return advice(NO_PARTNER);
  const lines = profile.offers.length
    ? profile.offers.map((offer, index) => {
        const via = offer.via === "MANUAL_LINK" ? " (عبر الربط اليدوي)" : offer.via === "WEBSITE" ? " (من موقعك)" : "";
        const inputs = offer.inputs.length ? ` — يحتاج: ${offer.inputs.map((slot) => `${SLOT_LABELS[slot]}${offer.requiredInputs.includes(slot) ? "" : " (اختياري)"}`).join("، ")}` : "";
        return `${index + 1}. ${offer.label}${via}${inputs}`;
      })
    : ["لا يقدّم نشاطك شيئًا عبر جاسم كونكت بعد: اكتب «خدمات شركتي» لتربط نظامك وتفتح خدماته."];
  const hint = profile.kindHint;
  const hintLine = hint.source === "OWNER" ? `نوع نشاطك: «${hint.label}» (ثبّتّه أنت).` : `أقترح أن نوع نشاطك «${hint.label}». أكّده أو غيّره.`;
  const options = [
    ...(hint.source === "SUGGESTED" ? [{ label: `أكّد «${hint.label}»`, message: `نوع نشاطي ${hint.label}` }] : []),
    ...CONNECT_KIND_HINTS.filter((kind) => kind !== hint.kind).slice(0, 5).map((kind) => ({ label: KIND_LABELS[kind], message: `نوع نشاطي ${KIND_LABELS[kind]}` })),
  ];
  return advice(
    `${lead ? `${lead}\n` : ""}ما يقدّمه «${profile.businessName}» عبر جاسم كونكت:\n${lines.join("\n")}\n${hintLine} هذا الملف وصف فقط: لا يمنح أي صلاحية، وكل طلب يمر بتأكيد صاحبه.`,
    options,
  );
}

const NO_PARTNER = "متجرك غير مربوط بجاسم كونكت بعد. الربط مجاني: افتح صفحة «جاسم كونكت»، أضف نشاطك وموقعك، وأثبت ملكية النطاق بسجل DNS — رابط الموقع وحده ليس إثباتًا للملكية، ولن أطلب منك كلمة مرور متجرك أبدًا.";

export async function executeConnectMerchantTurn(input: { actorId?: string; market: Market; message: string }): Promise<Turn | null> {
  const section = connectStoreSection(input.message);
  if (section) return input.actorId ? withStoreCard(advice(SECTION_PROMPT[section]), section) : advice("سجّل الدخول أولًا لأعرض لك نشاطك.");
  const intent = connectMerchantIntent(input.message);
  if (!intent) return null;
  if (intent === "JOIN") return connectEnabled() ? connectJoinTurn(input) : null;
  if (!input.actorId) return advice("سجّل الدخول أولًا لأعرض لك ربط متجرك.");
  const [own] = await db
    .select({ id: connectPartners.id })
    .from(connectPartners)
    .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
    .where(and(eq(connectPartners.marketId, input.market.id), eq(businessProfiles.ownerUserId, input.actorId)))
    .orderBy(desc(connectPartners.createdAt))
    .limit(1);
  if (!own) return intent === "MANUAL_REQUESTS" || intent === "PROMOTE" || intent === "KIND" ? null : advice(NO_PARTNER);
  if (intent === "PROFILE" || intent === "KIND") {
    if (!connectEnabled()) return null;
    if (intent === "KIND") {
      const kind = kindFromWords(input.message);
      if (!kind) return profileTurn(own.id, `لم أعرف هذا النوع. اختر واحدًا: ${CONNECT_KIND_HINTS.map((item) => KIND_LABELS[item]).join("، ")}.`);
      await setConnectKindHint(input.actorId, own.id, kind);
      return profileTurn(own.id, `ثبّتُ نوع نشاطك: «${KIND_LABELS[kind]}». النوع للعرض والترتيب فقط، ولا يغيّر صلاحياتك.`);
    }
    return profileTurn(own.id);
  }
  if (intent === "MANUAL_REQUESTS") {
    if (!connectEnabled()) return null;
    const open = (await ownerManualRequests(own.id)).filter((row) => row.open);
    if (!open.length) return advice("لا توجد طلبات مفتوحة عبر الربط اليدوي الآن.");
    const lines = open.slice(0, 10).map((row, index) => `${index + 1}. «${String((row.details as { details?: unknown }).details ?? "").slice(0, 80)}» — ${MANUAL_STATUS_TEXT[row.status as keyof typeof MANUAL_STATUS_TEXT] ?? row.status} — ${row.link}`);
    return advice(`الطلبات المفتوحة عبر الربط اليدوي:\n${lines.join("\n")}\nأرسل لكل طلب رابطه إلى نشاطك؛ الرابط يعرض الطلب وحده دون هوية صاحبه، وينتهي عند إغلاق الطلب أو بعد 24 ساعة.`);
  }
  if (intent === "PROMOTE") {
    if (!connectEnabled()) return null;
    const text = normalizeSearch(input.message).replace(/[؟?!.،,]/gu, " ").replace(/\s+/g, " ").trim();
    const match = PROMOTE.exec(text);
    const pick = Number(match?.[1] ?? match?.[2] ?? 0);
    const cards = await db
      .select({ id: connectOffers.id, title: connectOffers.title, priceMinor: connectOffers.priceMinor, currencyCode: connectOffers.currencyCode, minorUnitScale: connectOffers.minorUnitScale })
      .from(connectOffers)
      .where(and(eq(connectOffers.partnerId, own.id), eq(connectOffers.status, "PUBLISHED")))
      .orderBy(desc(connectOffers.sourceCheckedAt), asc(connectOffers.id))
      .limit(5);
    if (!cards.length) return advice("لا توجد بطاقات منشورة من موقعك بعد. اربط مصدر الكتالوج وحدّثه أولًا، ثم اطلب ترويج بطاقة.");
    const chosen = pick >= 1 ? cards[pick - 1] : cards.length === 1 ? cards[0] : undefined;
    if (chosen) {
      const { connectCardPromotionTurn } = await import("./commerce-turn");
      return (await connectCardPromotionTurn(input.actorId, input.market, chosen.id, chosen.title)) as unknown as Turn;
    }
    const lines = cards.map((card, index) => `${index + 1}. «${card.title.slice(0, 60)}» — ${card.priceMinor != null ? `${(card.priceMinor / 10 ** (card.minorUnitScale ?? 0)).toFixed(card.minorUnitScale ?? 0)} ${card.currencyCode}` : "بلا سعر موثّق"}`);
    return advice(
      `بطاقات موقعك المنشورة في جاسم كونكت:\n${lines.join("\n")}\nاختر بطاقة لأعرض مواضع ترويجها وأسعارها. تبقى البطاقة خارجية: السعر من موقعك والشراء والدفع لدى نشاطك.`,
      cards.map((card, index) => ({ label: `روّج «${card.title.slice(0, 24)}»`, message: `روّج بطاقة موقعي ${index + 1}` })),
    );
  }
  const view = await partnerView(input.actorId, input.market.id, own.id);
  const mode = view.participationMode as ConnectParticipationMode;

  if (intent === "EXTERNAL") {
    const external = view.participation.externalPurchase;
    const included = CONNECT_EXTERNAL_PURCHASE_MODES.includes(mode);
    const state = !included
      ? "وضعك الحالي «البيع داخل جاسم» لا يشمل الشراء من موقعك. غيّر الوضع من هذه البطاقة."
      : external.enabled
        ? "الشراء من موقعك مفعّل: بطاقات منتجاتك تفتح صفحة المنتج في موقعك الموثّق، والدفع يتم هناك."
        : `اخترت الشراء من موقعك، لكنه غير مفعّل بعد: ${external.requirements.join(" ")}`;
    return withStoreCard(advice(`${state} فتح الرابط وحده ليس بيعًا، ولا تُستحق عليه عمولة إلا باتفاق مقبول وتحويل موثّق.`), "MODE");
  }

  // IMPORT: read-only readiness per product; the owner confirms each import in the card.
  if (!CONNECT_INTERNAL_SALE_MODES.includes(mode))
    return withStoreCard(advice("وضعك الحالي «الشراء من موقع التاجر» لا يشمل البيع داخل جاسم. لبيع منتجات متجرك هنا اختر من البطاقة البيع داخل جاسم أو الوضعين معًا، ثم استورد كل منتج بتأكيدك."), "MODE");
  const catalog = await db
    .select({ id: connectOffers.id })
    .from(connectOffers)
    .where(and(eq(connectOffers.partnerId, own.id), eq(connectOffers.status, "PUBLISHED")))
    .orderBy(desc(connectOffers.sourceCheckedAt))
    .limit(5);
  if (!catalog.length) return withStoreCard(advice("لم أقرأ أي منتج من متجرك بعد. أضف مصدر الكتالوج (ملف المنتجات أو الواجهة أو صفحة المنتج) من هذه البطاقة، ثم زامنه بعد اعتماده."), "CATALOG");
  const lines: string[] = [];
  for (const [index, row] of catalog.entries()) {
    const preview = await previewConnectImport({ actorId: input.actorId, market: input.market, partnerId: own.id, offerId: row.id });
    const price = preview.price ? `${preview.price} ${preview.currency}` : "بلا سعر موثّق";
    const status = preview.alreadyImportedListingId ? "مستورد مسبقًا" : preview.canImport ? "جاهز للاستيراد" : preview.blockers[0]?.message ?? "غير جاهز";
    lines.push(`${index + 1}. «${preview.title.slice(0, 60)}» — ${price} — ${status}`);
  }
  return withStoreCard(advice(
    `منتجات متجرك المقروءة عبر جاسم كونكت:\n${lines.join("\n")}\nالاستيراد مجاني ويتم لكل منتج من هذه البطاقة بتأكيدك: السعر من متجرك الموثّق، أما الصورة والكمية والموقع وطريقة التسليم فتحددها أنت. لا أنشر شيئًا دون تأكيدك.`,
  ), "CATALOG");
}
