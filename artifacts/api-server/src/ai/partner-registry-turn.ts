/**
 * Item 5, the partners' portal as cards in the one conversation (DINAR_PARTNER_JOIN_CARD, with the registry
 * DINAR_PARTNER_REGISTRY). No page and no dashboard:
 *
 *   «أنا شركة توصيل بدي أربط نفسي»، «بدي انضم لسائقي جاسم»، «أنا سائق مستقل بدي انضم»
 *       → the join card: with a site or system the Connect path, without one Jassim's drivers system.
 *         Passenger transport is declared there with licence and insurance references, never assumed.
 *   «ملف شراكتي»                            → the partner's own card: level, method, facts, what is missing.
 *   «مناطق شراكتي: …»، «أنواع طلباتي: …»، «سياسة الإلغاء: …»، «نقل الركاب: ترخيص … تأمين …»
 *   «شركاء جاسم» (anyone)                   → the market's partners and what Jassim can do with each.
 *   An active admin: «أدرج شريك <الاسم> <الرابط الرسمي> …» and «نقل الركاب بانتظار الاعتماد».
 *
 * Every card says what was and was not done. Nothing here creates an order or a payment.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { businessProfiles, connectPartners, db, driverProfiles } from "@workspace/db";
import { ComposedSurfaceSchema, type ComposedSurface } from "@workspace/api-zod/surface-composition";
import {
  addListedPartner, areasOf, connectPartnerView, declareRide, driverPartnerView, marketRegistry, METHOD_LABELS, ORDER_TYPE_LABELS, orderTypesOf, partnerRegistryEnabled,
  OTHER_AREAS, pendingRideReviews, pricesOf, reviewRide, SERVICE_KIND_LABELS, serviceKindsOf, updateRegistryFacts, type RegistryView, type Subject,
} from "../connect/partner-registry";
import { normalizeSearch } from "./search-context";
import type { ToolResult } from "./tool-registry";
import type { marketFor } from "../lib/markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Turn = { tool: string; version: 1; result: ToolResult };

export function partnerJoinCardEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_PARTNER_JOIN_CARD === "true" && partnerRegistryEnabled(env);
}

const fold = (message: string) => normalizeSearch(message).replace(/ة/gu, "ه").replace(/[؟?!.]+$/u, "").replace(/\s+/gu, " ").trim();
const LEAD = String.raw`^(?:جاسم\s+)?(?:(?:انا|احنا|نحن)\s+)?`;
const WANT = String.raw`(?:اريد|ابي|ابغي|ابغى|بدي|ودي|حاب|نبي|بدنا|نريد)`;
const JOIN_VERB = String.raw`(?:انضم|ننضم|اشترك|نشترك|اسجل|نسجل|اربط|نربط|اشتغل|نشتغل)`;
const NETWORK = String.raw`(?:سائقي\s+جاسم|سواقين\s+جاسم|شبك[هة]\s+(?:شركاء\s+)?جاسم|شركاء\s+جاسم|نظام\s+(?:ال)?سائقين|نظام\s+سائقي\s+جاسم)`;
/** A company that serves others (delivery, shipping, passenger transport) asking to join, in its own words. */
const COMPANY_JOIN = new RegExp(String.raw`${LEAD}(?:عندي\s+|عندنا\s+|لدي\s+)?(?:شركه|شركتي|مكتب|مكتبي)\s+(?:لل|ال)?(?:توصيل|شحن|نقل)(?:\s+(?:ال)?(?:ركاب|اشخاص|طرود|طعام))?\s+(?:و\s*)?${WANT}\s+(?:ان\s+)?${JOIN_VERB}(?:\s+(?:نفسي|نفسها|نفسنا|شركتي|معك|معكم|عندك|عندكم|ب?جاسم|مع\s+جاسم|في\s+جاسم|لجاسم))*$`, "u");
const NETWORK_JOIN = new RegExp(String.raw`${LEAD}(?:${WANT}\s+(?:ان\s+)?)?${JOIN_VERB}\s+(?:ل|ال[ىي]\s+|في\s+|ب|مع\s+)?${NETWORK}$`, "u");
const DRIVER_JOIN = new RegExp(String.raw`${LEAD}(?:سائق|سواق|كابتن|مندوب)\s+(?:توصيل\s+)?(?:مستقل|حر)\s+(?:و\s*)?${WANT}\s+(?:ان\s+)?${JOIN_VERB}(?:\s+(?:لجاسم|مع\s+جاسم|في\s+جاسم|ب?جاسم|معكم|عندكم|ل?${NETWORK}))*$`, "u");

export type PartnerIntent =
  | { kind: "JOIN"; driver: boolean; ride: boolean }
  | { kind: "MINE" }
  | { kind: "AREAS"; text: string }
  | { kind: "ORDER_TYPES"; text: string }
  | { kind: "SERVICES"; text: string }
  | { kind: "POLICY"; field: "cancellation" | "liability" | "hours"; text: string }
  | { kind: "PRICES"; text: string }
  | { kind: "RIDE"; licenceRef: string; insuranceRef: string }
  | { kind: "RIDE_INCOMPLETE" }
  | { kind: "DIRECTORY" }
  | { kind: "LIST_BRAND"; name: string; url: string; rest: string }
  | { kind: "RIDE_QUEUE" }
  | { kind: "RIDE_DECISION"; decision: "VERIFIED" | "REJECTED"; entryId: string };

const UUID = String.raw`([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})`;
/** Pure: what the message asks of the partners' registry, or undefined for anything else. */
export function partnerIntentOf(message: string): PartnerIntent | undefined {
  const raw = message.trim();
  if (raw.length > 300) return undefined;
  const text = fold(raw);
  if (COMPANY_JOIN.test(text) || NETWORK_JOIN.test(text) || DRIVER_JOIN.test(text)) {
    return { kind: "JOIN", driver: DRIVER_JOIN.test(text), ride: /(?:ركاب|اشخاص)/u.test(text) };
  }
  if (/^(?:جاسم\s+)?(?:اعرض\s+|افتح\s+|وريني\s+)?(?:ملف|مستوى|سجل|بطاق[هة])\s+شراكتي$/u.test(text)) return { kind: "MINE" };
  const after = (pattern: RegExp) => pattern.exec(raw)?.[1]?.trim();
  const areas = after(/^(?:جاسم\s+)?مناطق\s+شراكتي\s*[:：]\s*(.{2,240})$/u);
  if (areas) return { kind: "AREAS", text: areas };
  const types = after(/^(?:جاسم\s+)?أ?ا?نواع\s+طلباتي\s*[:：]\s*(.{2,240})$/u);
  if (types) return { kind: "ORDER_TYPES", text: types };
  const prices = after(/^(?:جاسم\s+)?(?:أ|ا)?سعار\s+(?:ال)?توصيل(?:\s+(?:عندي|عندنا|لدي|شركتي|لشركتي))?\s*[:：]\s*(.{2,280})$/u);
  if (prices) return { kind: "PRICES", text: prices };
  const services = after(/^(?:جاسم\s+)?خدمات\s+شراكتي\s*[:：]\s*(.{2,240})$/u);
  if (services) return { kind: "SERVICES", text: services };
  for (const [field, word] of [["cancellation", "الإلغاء|الالغاء"], ["liability", "المسؤولية|المسؤوليه|التعويض"], ["hours", "ساعات العمل|أوقات العمل|اوقات العمل"]] as const) {
    const policy = after(new RegExp(String.raw`^(?:جاسم\s+)?(?:سياس[ةه]\s+)?(?:${word})\s*[:：]\s*(.{2,200})$`, "u"));
    if (policy) return { kind: "POLICY", field, text: policy };
  }
  if (/^(?:جاسم\s+)?(?:أعلن\s+|اعلن\s+|أضف\s+|اضف\s+)?نقل\s+(?:ال)?ركاب(?:\s|[:：]|$)/u.test(raw.trim()) && /(?:ترخيص|رخص[ةه])/u.test(raw)) {
    const licenceRef = /(?:ترخيص|رخص[ةه])\s*(?:رقم\s*)?[:：]?\s*([\p{N}A-Za-z][\p{N}A-Za-z/-]{2,39})/u.exec(raw)?.[1];
    const insuranceRef = /(?:تأمين|تامين|وثيق[ةه])\s*(?:رقم\s*)?[:：]?\s*([\p{N}A-Za-z][\p{N}A-Za-z/-]{2,39})/u.exec(raw)?.[1];
    return licenceRef && insuranceRef ? { kind: "RIDE", licenceRef, insuranceRef } : { kind: "RIDE_INCOMPLETE" };
  }
  if (/^(?:جاسم\s+)?(?:(?:اعرض|وريني|من\s+هم|مين|ما\s+هم|شو)\s+)?(?:ال)?شركاء\s+جاسم(?:\s+(?:لل|في\s+ال)?(?:توصيل|شحن|نقل))?$/u.test(text)) return { kind: "DIRECTORY" };
  const brand = /^(?:جاسم\s+)?(?:أدرج|ادرج)\s+شريك\s+(.{2,80}?)\s+(https:\/\/\S{4,290})(?:\s+(.{0,120}))?$/u.exec(raw);
  if (brand) return { kind: "LIST_BRAND", name: brand[1]!.trim(), url: brand[2]!, rest: brand[3] ?? "" };
  if (/^(?:جاسم\s+)?(?:طلبات\s+)?نقل\s+(?:ال)?ركاب\s+(?:بانتظار|في\s+انتظار)\s+(?:ال)?اعتماد$/u.test(text)) return { kind: "RIDE_QUEUE" };
  const decision = new RegExp(String.raw`^(اعتمد|ارفض)\s+نقل\s+(?:ال)?ركاب\s+${UUID}$`, "u").exec(text);
  if (decision) return { kind: "RIDE_DECISION", decision: decision[1] === "اعتمد" ? "VERIFIED" : "REJECTED", entryId: decision[2]! };
  return undefined;
}

// ─── Cards ──────────────────────────────────────────────────────────────────────────────────────

const parse = (surface: unknown): ComposedSurface => ComposedSurfaceSchema.parse(surface);
const LEVEL_TONE = { LISTED: "NEUTRAL", CONNECTED: "INFO", OPERATIONAL: "SUCCESS", INTEGRATED: "SUCCESS" } as const;
const RIDE_TEXT: Record<string, string> = { NOT_DECLARED: "غير معلن", PENDING: "بانتظار مراجعة الترخيص والتأمين", VERIFIED: "معتمد", REJECTED: "مرفوض، أعد الإعلان بأرقام صحيحة", SUSPENDED: "موقوف" };
const ACCREDITATION_TEXT: Record<RegistryView["accreditation"], string> = { APPROVED: "معتمد", PENDING_REVIEW: "قيد المراجعة", REJECTED: "مرفوض", SUSPENDED: "موقوف", LISTED_BY_OWNER: "مُدرج من إدارة جاسم", HIDDEN: "مخفي" };
const list = (values: string[], none = "لم تُحدَّد بعد") => (values.length ? values.join("، ").slice(0, 120) : none);
const host = (url: string | null) => (url ? new URL(url).hostname : null);

/** Pure: the join card. Its buttons are phrases the existing flows already answer. */
export function joinSurface(input: { driver: boolean; ride: boolean; guest: boolean }): ComposedSurface {
  const routes = input.guest
    ? []
    : [
        ...(input.driver ? [] : [{ kind: "SEND", label: "عندي موقع أو نظام: اربطه", message: "خدمات شركتي", emphasis: "PRIMARY" }]),
        input.driver
          ? { kind: "SEND", label: "انضم لسائقي جاسم", message: "سجلني سائق", emphasis: "PRIMARY" }
          : { kind: "SEND", label: "بلا نظام: انضم لسائقي جاسم", message: "سجّل شركة توصيل", emphasis: "SECONDARY" },
      ];
  return parse({
    version: 1, label: "انضم إلى شبكة شركاء جاسم", size: "MEDIUM", state: "READY", testId: "partner-join",
    sections: [
      { type: "header", title: "انضم إلى شبكة شركاء جاسم", subtitle: input.driver ? "سائق مستقل" : "شركة خدمات", badge: { label: "شركاء", tone: "INFO" } },
      { type: "text", text: input.driver
        ? "بعد مراجعة بياناتك تصلك طلبات التوصيل القريبة منك في المحادثة: تقبلها أو تعتذر، وتحدّث حالتها حتى التسليم برمز من صاحب الطلب."
        : "اختر طريقك: إن كان لشركتك موقع أو نظام يربطه جاسم كونكت، وإن لم يكن تنضم إلى نظام سائقي جاسم وتستقبل الطلبات برابط من المحادثة." },
      { type: "facts", rows: [
        { label: "مُدرج", value: "يظهر اسمك ويُحوَّل الزبون لقناتك" },
        { label: "متصل", value: "خدماتك وأسعارك تُقرأ من مصدرك" },
        { label: "تشغيلي", value: "يصلك الطلب وتؤكد قبوله وحالته" },
        { label: "متكامل", value: "الطلب والحالة والإلغاء بين نظامك وجاسم" },
      ] },
      ...(input.ride ? [{ type: "notice", tone: "WARNING", text: "نقل الركاب يُعرض على الزبائن بعد مراجعة الترخيص والتأمين فقط. بعد التسجيل اكتب: «نقل الركاب: ترخيص <الرقم> تأمين <رقم الوثيقة>»." }] : []),
      { type: "notice", tone: "INFO", text: "مستواك يُحسب مما ربطته فعلًا، ولا يقول جاسم لزبون إن طلبه تم إلا بعد قبولك. العمولة 0% الآن، وجاسم لا يمسك المال. لم يُنشأ شيء بعد." },
      ...(routes.length ? [{ type: "actions", items: routes }] : []),
    ],
  });
}

/** Pure: one partner's own card. */
export function partnerSurface(view: RegistryView): ComposedSurface {
  const levelBadge = view.level ? { label: view.levelLabel, tone: LEVEL_TONE[view.level] } : { label: "قيد المراجعة", tone: "WARNING" };
  return parse({
    version: 1, label: `ملف شراكة ${view.name}`.slice(0, 80), size: "MEDIUM", state: "READY", testId: "partner-profile",
    sections: [
      { type: "header", title: view.name.slice(0, 120), subtitle: "ملف شراكتك في جاسم", badge: levelBadge },
      { type: "facts", rows: [
        { label: "المستوى", value: view.levelLabel },
        { label: "طريقة الربط", value: list(view.methods.map((method) => METHOD_LABELS[method]), "لا شيء بعد") },
        { label: "حالة الاعتماد", value: ACCREDITATION_TEXT[view.accreditation] },
        { label: "الخدمات", value: list(view.serviceKinds.map((kind) => SERVICE_KIND_LABELS[kind])) },
        { label: "أنواع الطلبات", value: list(view.orderTypes.map((type) => ORDER_TYPE_LABELS[type])) },
        { label: "المناطق", value: list(view.areas) },
        { label: "نقل الركاب", value: RIDE_TEXT[view.ride.status] ?? "غير معلن" },
        ...(view.policies.cancellation ? [{ label: "الإلغاء", value: view.policies.cancellation.slice(0, 120) }] : []),
        { label: "أسعار التوصيل", value: view.policies.prices?.length ? view.policies.prices.map((row) => `${row.area === OTHER_AREAS ? "باقي المناطق" : row.area} ${row.amount}`).join("، ").slice(0, 120) : "لم تُحدَّد بعد" },
      ] },
      { type: "text", text: view.claims.line },
      ...(view.nextSteps.length ? [{ type: "notice", tone: "INFO", text: `للمستوى التالي: ${view.nextSteps.join("؛ ")}`.slice(0, 600) }] : []),
      { type: "notice", tone: "INFO", text: "لتحديث بياناتك اكتب مثلًا: «مناطق شراكتي: عمان، الزرقاء» أو «أنواع طلباتي: طعام، طرود» أو «الإلغاء: مجاني قبل الاستلام» أو «أسعار التوصيل: عمان 2، باقي المناطق 3»." },
      ...(view.subject.kind === "CONNECT" ? [{ type: "actions", items: [{ kind: "SEND", label: "اربط خدمات شركتي", message: "خدمات شركتي", emphasis: "SECONDARY" }] }] : []),
    ],
  });
}

/** Pure: the market's partners and what Jassim can do with each. */
export function directorySurface(views: RegistryView[]): ComposedSurface {
  const rows = views.slice(0, 12).map((view) => [view.name.slice(0, 60), view.levelLabel, (view.claims.redirectOnly && host(view.officialUrl) ? `عبر قناته: ${host(view.officialUrl)}` : view.claims.sendsRequests ? "يرسل جاسم الطلب ويتابعه" : view.claims.showsPrices ? "يعرض الخدمات والأسعار" : "عرض فقط").slice(0, 60)]);
  return parse({
    version: 1, label: "شركاء جاسم", size: "MEDIUM", state: "READY", testId: "partner-directory",
    sections: [
      { type: "header", title: "شركاء جاسم", subtitle: `${views.length} شريك`, badge: { label: "شركاء", tone: "INFO" } },
      { type: "table", label: "الشركاء ومستوياتهم", columns: [{ key: "name", label: "الشريك" }, { key: "level", label: "المستوى" }, { key: "can", label: "ما يفعله جاسم" }], rows: rows.map((cells, index) => ({ key: `partner-${index}`, cells: cells.map((display) => ({ display })) })) },
      { type: "notice", tone: "INFO", text: "الشريك المُدرج يُطلب منه عبر قناته الرسمية، ولا يرسل جاسم إليه شيئًا." },
    ],
  });
}

// ─── The turn ───────────────────────────────────────────────────────────────────────────────────

const answer = (prompt: string, surface?: ComposedSurface, options?: { label: string; message: string }[]): Turn => ({
  tool: "partnerRegistry",
  version: 1,
  result: {
    kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query: {}, listings: [], prompt,
    advice: { kind: "CLARIFICATION_REQUIRED", scope: "DINAR_INTERNAL", topic: "CONNECT", ...(options?.length ? { options } : {}) },
    ...(surface ? { displaySurface: surface } : {}),
  } as ToolResult,
});

/** The actor's own subjects in this market: their Connect partners, then their driver or company profile. */
async function mySubjects(actorId: string, marketId: string): Promise<Subject[]> {
  const partners = await db
    .select({ id: connectPartners.id })
    .from(connectPartners)
    .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
    .where(and(eq(businessProfiles.ownerUserId, actorId), eq(connectPartners.marketId, marketId)))
    .limit(3);
  const drivers = await db.select({ id: driverProfiles.id }).from(driverProfiles).where(and(eq(driverProfiles.userId, actorId), eq(driverProfiles.marketId, marketId))).limit(1);
  return [...partners.map((row) => ({ partnerId: row.id })), ...drivers.map((row) => ({ driverProfileId: row.id }))];
}
const viewOf = (subject: Subject) => ("partnerId" in subject ? connectPartnerView(subject.partnerId) : driverPartnerView(subject.driverProfileId));
const NO_SUBJECT = "لا يوجد لك نشاط شريك في هذا السوق بعد. اكتب «أنا شركة توصيل بدي أربط نفسي» أو «أنا سائق مستقل بدي انضم» لتبدأ. لم يُنشأ شيء.";

export async function executePartnerRegistryTurn(input: { actorId?: string; market: Market; message: string }): Promise<Turn | null> {
  if (!partnerJoinCardEnabled()) return null;
  const intent = partnerIntentOf(input.message);
  if (!intent) return null;
  if (intent.kind === "JOIN") {
    const guest = !input.actorId;
    return answer(
      guest ? "سجّل حسابًا في جاسم أولًا، ثم اكتب لي من جديد لتنضم إلى شبكة الشركاء. لم يُنشأ شيء." : intent.driver ? "أهلًا بك. الانضمام لسائقي جاسم يبدأ بتسجيلك، ثم تراجع الإدارة بياناتك." : "أهلًا بشركتك. هذان طريقان للانضمام، اختر ما يناسبك.",
      joinSurface({ driver: intent.driver, ride: intent.ride, guest }),
    );
  }
  if (intent.kind === "DIRECTORY") {
    const views = (await marketRegistry(input.market.id)).filter((view) => view.level !== null);
    if (!views.length) return answer("لا يوجد شركاء معروضون في هذا السوق بعد.");
    return answer(`هؤلاء شركاء جاسم في هذا السوق، ومع كل واحد ما يستطيع جاسم فعله فعلًا.`, directorySurface(views));
  }
  if (!input.actorId) return null;
  const actorId = input.actorId;
  try {
    switch (intent.kind) {
      case "LIST_BRAND": {
        const kinds = serviceKindsOf(intent.rest);
        const added = await addListedPartner(actorId, input.market.id, { name: intent.name, officialUrl: intent.url, serviceKinds: kinds });
        return answer(`أُدرج «${intent.name}» كشريك مُدرج: يظهر للزبائن ويُحوَّلون إلى قناته الرسمية فقط، ولا يُرسل إليه شيء ولا تُقرأ بيانات من موقعه. رقمه في السجل ${added.entryId}.`);
      }
      case "RIDE_QUEUE": {
        const queue = await pendingRideReviews(actorId, input.market.id);
        if (!queue) return null;
        if (!queue.length) return answer("لا توجد طلبات نقل ركاب بانتظار الاعتماد.");
        const lines = queue.slice(0, 5).map((row, index) => `${index + 1}. ترخيص ${row.licenceRef} وتأمين ${row.insuranceRef} (${row.id})`);
        return answer(
          `${queue.length} بانتظار مراجعتك. تحقّق من الترخيص ووثيقة التأمين لدى الجهة المختصة قبل الاعتماد:\n${lines.join("\n")}`,
          undefined,
          queue.slice(0, 3).flatMap((row, index) => [{ label: `اعتمد ${index + 1}`, message: `اعتمد نقل الركاب ${row.id}` }, { label: `ارفض ${index + 1}`, message: `ارفض نقل الركاب ${row.id}` }]),
        );
      }
      case "RIDE_DECISION": {
        await reviewRide(actorId, intent.entryId, intent.decision);
        return answer(intent.decision === "VERIFIED" ? "اعتُمد نقل الركاب لهذا الشريك، وصار يُعرض على الزبائن." : "رُفض نقل الركاب لهذا الشريك، ولن يُعرض على الزبائن.");
      }
      default:
        break;
    }
    const subjects = await mySubjects(actorId, input.market.id);
    if (!subjects.length) return answer(NO_SUBJECT);
    const subject = subjects[0]!;
    const card = async (prompt: string) => {
      const view = await viewOf(subject);
      return view ? answer(prompt, partnerSurface(view)) : answer(NO_SUBJECT);
    };
    switch (intent.kind) {
      case "MINE":
        return card(subjects.length > 1 ? "هذا ملف شراكتك الأول؛ لديك أكثر من نشاط، والتعديلات تُحفظ لهذا النشاط." : "هذا ملف شراكتك في جاسم.");
      case "AREAS": {
        const areas = areasOf(intent.text);
        if (!areas.length) return answer("لم أفهم المناطق. اكتبها مفصولة بفواصل، مثل: «مناطق شراكتي: عمان، الزرقاء». لم يتغير شيء.");
        await updateRegistryFacts(actorId, subject, { areas });
        return card(`حفظت مناطقك: ${areas.join("، ")}.`);
      }
      case "ORDER_TYPES": {
        const orderTypes = orderTypesOf(intent.text).filter((type) => type !== "PASSENGERS");
        if (!orderTypes.length) return answer("لم أتعرف على أنواع الطلبات. مثال: «أنواع طلباتي: طعام، طرود، أثاث». لم يتغير شيء.");
        await updateRegistryFacts(actorId, subject, { orderTypes });
        return card("حفظت أنواع الطلبات التي تقبلها. نقل الركاب يُعلن بترخيصه وتأمينه.");
      }
      case "SERVICES": {
        const serviceKinds = serviceKindsOf(intent.text).filter((kind) => kind !== "RIDE");
        if (!serviceKinds.length) return answer("لم أتعرف على الخدمات. مثال: «خدمات شراكتي: توصيل، طعام». لم يتغير شيء.");
        await updateRegistryFacts(actorId, subject, { serviceKinds });
        return card("حفظت خدماتك.");
      }
      case "POLICY":
        await updateRegistryFacts(actorId, subject, { policies: { [intent.field]: intent.text } });
        return card("حفظت سياستك كما كتبتها، وتظهر للزبون قبل طلبه.");
      case "PRICES": {
        const rows = pricesOf(intent.text);
        if (!rows) return answer("لم أفهم كل الأسعار. اكتب كل منطقة ثم سعرها، مثل: «أسعار التوصيل: عمان 2، الزرقاء 3، باقي المناطق 4». لم يتغير شيء.");
        await updateRegistryFacts(actorId, subject, { prices: rows });
        return card("حفظت أسعار التوصيل. يراها البائع والمشتري قبل طلب التوصيل منك، وتصلك معها الطلبات دون أن تعرض سعرًا كل مرة.");
      }
      case "RIDE_INCOMPLETE":
        return answer("نقل الركاب يحتاج رقم الترخيص ورقم وثيقة التأمين معًا، مثل: «نقل الركاب: ترخيص 12345 تأمين INS-678». لم يتغير شيء.");
      case "RIDE":
        await declareRide(actorId, subject, { licenceRef: intent.licenceRef, insuranceRef: intent.insuranceRef });
        return card("سجلت إعلانك لنقل الركاب، وهو الآن بانتظار مراجعة الإدارة للترخيص والتأمين. لن يُعرض على الزبائن قبل الاعتماد.");
      default:
        return null;
    }
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 404) return intent.kind === "LIST_BRAND" || intent.kind === "RIDE_DECISION" ? null : answer(NO_SUBJECT);
    if (status === 400 || status === 409) return answer(`${(error as Error).message}. لم يتغير شيء.`);
    throw error;
  }
}
