/**
 * Delivery steps from the one Jassim conversation (owner rule 2026-12-31: every party can do every step by
 * typing, voice or call, the same path as the card; flag DINAR_DELIVERY_CHAT with DINAR_CHAT_FULL_CONTROL and
 * the delivery standard, all off by default):
 *  - whoever needs a carrier: «ابعتلي سائق», «اقبل أجرة السائق», «ارفض أجرة السائق», «ألغِ التوصيل»;
 *  - the seller who carries it: «سأوصّله بنفسي», «خرجت للتوصيل»;
 *  - the driver: «اقبل التوصيل», «أعتذر عن التوصيل», «أجرتي 3», «أنا في الطريق», «سلمت الطلب برمز 1234».
 *
 * Words are read by code, never by a model. Each step reaches someone else or binds the person, so it is an F0
 * pending action (DELIVERY_STEP): the review says what will happen, with the carrier and the amount, and the step
 * runs only after «نعم» or the card's button, through the same authority as the order card. Anything else is null.
 */
import { areaChoices } from "./places";
import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { ProductControlPayload } from "@workspace/api-zod/conversation-runtime";
import { aiResultSets, db } from "@workspace/db";
import { autoReviewOn } from "../lib/auto-review";
import type { marketFor } from "../lib/markets";
import { carrierOptions, chatDeliveryTargets, deliveryChatOn, deliveryProblemsOn, dispatchPlan, clearFixedDriver, combinedPlan, compoundTasksOn, driverDayOf, fixedDriverOn, fixedDriverView, merchantDay, merchantDispatchOn, setFixedDriver, type ChatDeliveryTarget } from "../lib/order-delivery";
import { confirmPendingAction, createPendingAction } from "./action-foundation";
import type { ToolResult } from "./tool-registry";
import { driverWorkOn, setDriverWork, type DriverWorkPatch } from "../lib/driver";
import { ORDER_TYPE_LABELS, orderTypesOf, type OrderType } from "../connect/partner-registry";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Turn = { tool: string; version: number; result: ToolResult };
type Input = { conversationId: string; message: string; market: Market; actorId: string };

export const DELIVERY_STEPS = ["REQUEST", "FARE_YES", "FARE_NO", "OWN_START", "OWN_WAY", "CANCEL", "PROBLEM_RETRY", "PROBLEM_RETURN", "PROBLEM_REASSIGN", "DRIVER_ACCEPT", "DRIVER_DECLINE", "DRIVER_QUOTE", "DRIVER_WAY", "DRIVER_DONE", "DRIVER_PROBLEM", "DRIVER_AT_PICKUP", "DRIVER_AT_DROPOFF"] as const;
export type DeliveryStep = (typeof DELIVERY_STEPS)[number];

const LABEL: Record<DeliveryStep, string> = {
  REQUEST: "طلب التوصيل", FARE_YES: "قبول أجرة السائق", FARE_NO: "رفض أجرة السائق", OWN_START: "توصيله بنفسك", OWN_WAY: "خروجك للتوصيل", CANCEL: "إلغاء التوصيل", PROBLEM_RETRY: "طلب محاولة ثانية", PROBLEM_RETURN: "إرجاع الطلب إليك", PROBLEM_REASSIGN: "طلب سائق بديل",
  DRIVER_ACCEPT: "قبول التوصيل", DRIVER_DECLINE: "الاعتذار عن التوصيل", DRIVER_QUOTE: "عرض أجرتك", DRIVER_WAY: "خروجك بالطلب", DRIVER_DONE: "تسجيل التسليم", DRIVER_PROBLEM: "إبلاغ الطرفين بالمشكلة", DRIVER_AT_PICKUP: "وصولك للاستلام", DRIVER_AT_DROPOFF: "وصولك للمشتري",
};
export const DELIVERY_STEP_EFFECT: Record<DeliveryStep, string> = {
  REQUEST: "يصل الطلب للموصّل ويرى المناطق فقط حتى يقبل. تُدفع الأجرة له مباشرة خارج جاسم.",
  FARE_YES: "يبدأ التوصيل بهذه الأجرة، ويراها الطرفان والسائق نفسها. تُدفع للسائق مباشرة خارج جاسم.",
  FARE_NO: "ينتهي هذا الطلب مع السائق، وتختار موصّلًا غيره.",
  OWN_START: "يتابع المشتري التوصيل بالخطوات نفسها، وينتهي برمز الاستلام منه.",
  OWN_WAY: "يصل للمشتري أن الطلب خرج إليه.",
  CANCEL: "يُلغى التوصيل ويصل ذلك للموصّل.",
  PROBLEM_RETRY: "يصل للسائق أن يحاول مرة ثانية، ويبقى الطلب معه.",
  PROBLEM_RETURN: "يعيد السائق الطلب إليك، وينتهي التوصيل بأنه لم يُسلَّم.",
  PROBLEM_REASSIGN: "ينتهي توصيل هذا السائق، وتختار موصّلًا بديلًا يستلم الطلب منه إن كان معه.",
  DRIVER_ACCEPT: "يصبح التوصيل لك، ويظهر لك العنوان ورقم الهاتف.",
  DRIVER_DECLINE: "يُعرض الطلب على موصّل غيرك.",
  DRIVER_QUOTE: "تصل أجرتك لمن طلب التوصيل، ويبدأ حين يقبلها.",
  DRIVER_WAY: "يصل للطرفين أن الطلب معك في الطريق.",
  DRIVER_DONE: "يُسجَّل التسليم بالرمز الذي أعطاك إياه المشتري. الرمز الخاطئ يُحسب محاولة من خمس.",
  DRIVER_AT_PICKUP: "يصل للبائع أنك عنده لتستلم الطلب.",
  DRIVER_AT_DROPOFF: "يصل للمشتري أنك عند العنوان ليجهّز رمز التسليم.",
  DRIVER_PROBLEM: "يصل للمشتري والبائع فورًا، وينتظر قرار البائع. لا تسلّم الطلب لغير المشتري ولا تعده قبل قراره.",
};

// ─── Words (normalized by normalizeControlText: folded letters, ة→ه, no punctuation) ───────────────────────────

type Intent = { kind: "REQUEST" | "FARE_YES" | "FARE_NO" | "OWN_START" | "WAY" | "CANCEL" | "DRIVER_ACCEPT" | "DRIVER_DECLINE" | "QUOTE" | "DONE" | "PROBLEM" | "RETRY" | "RETURN" | "REASSIGN" | "EARNINGS" | "AT_PICKUP" | "AT_DROPOFF"; ref?: string; amount?: string; code?: string; problem?: "BUYER_UNAVAILABLE" | "ADDRESS_UNREACHABLE" | "VEHICLE_BREAKDOWN"; reason?: string };
const REF = String.raw`(?:\s+(?:لل)?(?:طلب\s+)?(?:رقم\s+)?#?([0-9a-f]{8}))?`;
const CARRIER = String.raw`(?:ال)?(?:سائق|سواق|موصل|مندوب|كابتن)`;
const PATTERNS: [Intent["kind"], RegExp][] = [
  ["REQUEST", new RegExp(String.raw`^(?:ابعتلي|ابعثلي|ابعت\s+لي|ابعث\s+لي|ارسل\s+لي|ارسللي|جيبلي|جيب\s+لي|اطلب\s+لي|اطلبلي|اطلب)\s+(?:${CARRIER}|توصيل)(?:\s+(?:لل)?(?:طلب|طلبي))?${REF}$`, "u")],
  ["FARE_YES", new RegExp(String.raw`^(?:اقبل|وافق\s+علي|موافق\s+علي)\s+(?:ال)?اجره\s+${CARRIER}${REF}$`, "u")],
  ["FARE_NO", new RegExp(String.raw`^(?:ارفض|رفض|لا\s+اقبل)\s+(?:ال)?اجره(?:\s+${CARRIER})?${REF}$`, "u")],
  ["OWN_START", new RegExp(String.raw`^(?:انا\s+)?(?:ساوصل|سوف\s+اوصل|راح\s+اوصل|رح\s+اوصل|بوصل|اوصل)(?:ه|ها)?(?:\s+(?:ال)?طلب)?\s+بنفسي${REF}$`, "u")],
  ["WAY", new RegExp(String.raw`^(?:خرجت|طلعت)(?:\s+(?:لل|بال)?(?:توصيل|طلب))?${REF}$|^(?:(?:استلمته|استلمت\s+(?:ال)?طلب)\s+)?(?:و\s*)?(?:انا\s+)?(?:في|ف|ع|علي)\s*(?:ال)?طريق${REF}$`, "u")],
  ["CANCEL", new RegExp(String.raw`^(?:الغ|الغي|الغاء|كنسل)\s+(?:ال)?توصيل${REF}$`, "u")],
  ["DRIVER_ACCEPT", new RegExp(String.raw`^(?:اقبل|قبلت|موافق\s+علي)\s+(?:ال)?توصيل(?:\s+(?:ال)?جديد)?${REF}$`, "u")],
  ["DRIVER_DECLINE", new RegExp(String.raw`^(?:اعتذر|بعتذر|ارفض)\s+(?:عن\s+)?(?:ال)?توصيل(?:\s+(?:لان(?:ي|ه)?\s+|بسبب\s+)?(?:مشغول|بعيد|المكان\s+بعيد|الاجره\s+قليله|الاجره\s+ما\s+تناسبني|السعر\s+قليل|مركبتي\s+ما\s+تناسب|ما\s+تناسب\s+مركبتي))?${REF}$`, "u")],
  ["AT_PICKUP", new RegExp(String.raw`^(?:انا\s+)?وصلت\s+(?:لل?استلام|عند\s+(?:ال)?بائع|لل?بائع|لل?محل|عند\s+(?:ال)?محل)${REF}$`, "u")],
  ["AT_DROPOFF", new RegExp(String.raw`^(?:انا\s+)?(?:وصلت\s+(?:لل?مشتري|عند\s+(?:ال)?مشتري|لل?عنوان|لل?عميل)|عند\s+(?:ال)?باب)${REF}$`, "u")],
  ["RETRY", new RegExp(String.raw`^(?:خلي\s+${CARRIER}\s+)?(?:يحاول|حاول)\s+(?:مره|مرة)\s+(?:ثانيه|تانيه|اخري|ثانية)${REF}$`, "u")],
  ["RETURN", new RegExp(String.raw`^(?:رجع|ارجع|اعد|خلي\s+${CARRIER}\s+(?:يرجع|يعيد))(?:ه|ها)?(?:\s+(?:ال)?طلب)?(?:\s+(?:لي|الي|علي))?${REF}$`, "u")],
  ["REASSIGN", new RegExp(String.raw`^(?:اطلب|ابعت|ابعث|جيب|هات)(?:\s*لي)?\s+${CARRIER}\s+(?:بديل|ثاني|تاني|اخر)${REF}$|^حول(?:ه|ها)?\s+(?:ال)?(?:طلب\s+)?(?:ل|الي\s+)${CARRIER}\s+(?:ثاني|تاني|اخر|بديل)${REF}$`, "u")],
  ["EARNINGS", /^(?:دخلي|ربحي|كسبي|شو\s+دخلي|كم\s+(?:كسبت|دخلي|ربحت))(?:\s+(?:اليوم|النهارده|هاليوم))?$/u],
];
const PROBLEM = /^(?:ال)?(?:مشتري|عميل|زبون)\s+(?:مش|مو|ما\s+هو|غير|ليس|لا)\s*(?:موجود|يرد|برد|برد\s+علي|متواجد|بالبيت)|^(?:ال)?(?:مشتري|عميل|زبون)\s+ما\s+(?:يرد|برد|رد|فتح)|^(?:ما|لم)\s+(?:لقيت|اجد|وجدت|لاقي)\s+(?:ال)?(?:عنوان|مكان|بيت)|^(?:ال)?عنوان\s+(?:غلط|خطا|غير\s+واضح|ناقص)/u;
const QUOTE = /^(?:اجرتي|سعري|اعرض\s+اجرتي)(?:\s+(?:لل)?(?:توصيل|طلب))?\s*[:：]?\s*([0-9٠-٩]{1,6}(?:[.,٫][0-9٠-٩]{1,3})?)(?:\s*(?:دينار|دنانير|jod))?(?:\s+(?:لل)?(?:طلب\s+)?#?([0-9a-f]{8}))?$/iu;
const DONE = /^(?:سلمت|سلمته|وصلت|وصلته)(?:\s+(?:ال)?طلب)?\s+(?:ب)?(?:ال)?(?:رمز|كود)\s+(\d{4})(?:\s+(?:لل)?(?:طلب\s+)?#?([0-9a-f]{8}))?$/u;
const fold = (raw: string) => raw.trim().replace(/[أإآ]/gu, "ا").replace(/ة/gu, "ه").replace(/ى/gu, "ي").replace(/[\u064B-\u0652\u0640]/gu, "").replace(/^(?:جاسم|يا\s+جاسم)\s+/u, "");

/** Pure: the delivery step a sentence asks for. The amount is read from the raw words, where a decimal point survives. */
export function deliveryIntentOf(normalized: string, raw = normalized): Intent | undefined {
  const quote = QUOTE.exec(fold(raw));
  if (quote) return { kind: "QUOTE", amount: quote[1]!.replace(/[٠-٩]/gu, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace(/[,٫]/u, "."), ...(quote[2] ? { ref: quote[2] } : {}) };
  const text = normalized.replace(/^(?:جاسم|يا\s+جاسم)\s+/u, "");
  const breakdown = /^(?:انا\s+)?(?:تعطلت|خربت|تعطل|خرب|عطلت)\s+(?:(?:ال)?(?:سياره|مركبه|موتور|دراجه|دراجتي|سيارتي|مركبتي|موتوري))/u.test(text);
  if (breakdown) return { kind: "PROBLEM", problem: "VEHICLE_BREAKDOWN", ...(/#?([0-9a-f]{8})$/u.exec(text)?.[1] ? { ref: /#?([0-9a-f]{8})$/u.exec(text)![1] } : {}) };
  const problem = PROBLEM.exec(text.replace(/\s+#?[0-9a-f]{8}$/u, ""));
  if (problem) return { kind: "PROBLEM", problem: /عنوان|مكان|(?<!بال)بيت/u.test(problem[0]) ? "ADDRESS_UNREACHABLE" : "BUYER_UNAVAILABLE", ...(/#?([0-9a-f]{8})$/u.exec(text)?.[1] ? { ref: /#?([0-9a-f]{8})$/u.exec(text)![1] } : {}) };
  const done = DONE.exec(text);
  if (done) return { kind: "DONE", code: done[1], ...(done[2] ? { ref: done[2] } : {}) };
  for (const [kind, pattern] of PATTERNS) {
    const match = pattern.exec(text);
    if (match) {
      const reason = kind === "DRIVER_DECLINE" ? (/مشغول/u.test(text) ? "BUSY" : /بعيد/u.test(text) ? "FAR" : /اجره|سعر/u.test(text) ? "PRICE" : /مركبت/u.test(text) ? "VEHICLE" : undefined) : undefined;
      const ref = match.slice(1).find(Boolean);
      return { kind, ...(ref ? { ref } : {}), ...(reason ? { reason } : {}) };
    }
  }
  return undefined;
}

// ─── Turn shapes ─────────────────────────────────────────────────────────────

function notice(title: string, lines: string[], tone: "INFO" | "UNAVAILABLE" | "REFUSED" = "INFO", options?: { label: string; message: string }[], extra: { resultSetId?: string; query?: Record<string, unknown> } = {}): Turn {
  const control = { view: "CONTROL_NOTICE", tone, title, lines: lines.slice(0, 6), ...(options?.length ? { options: options.slice(0, 6) } : {}) };
  return {
    tool: "productControl",
    version: 1,
    result: { kind: "SURFACE", surface: "CONTROL_NOTICE", resultSetId: extra.resultSetId ?? randomUUID(), prompt: [title, ...lines].join(" "), query: extra.query ?? {}, listings: [], control: ProductControlPayload.parse(control) },
  };
}
const short = (id: string) => id.slice(0, 8);
const DECLINE_WORDS: Record<string, string> = { BUSY: "مشغول", FAR: "المكان بعيد", PRICE: "الأجرة لا تناسب", VEHICLE: "المركبة لا تناسب" };

/** Which of the person's orders the words fit, and what the review will say about it. */
type Fit = { target: ChatDeliveryTarget; step: DeliveryStep; summary: string; values?: Record<string, string>; blocked?: string };
function fitOf(intent: Intent, target: ChatDeliveryTarget, currency: string): Fit | null {
  const current = target.card?.current;
  const job = target.job;
  switch (intent.kind) {
    case "REQUEST":
      return target.as === "PARTY" && target.card?.canRequest ? { target, step: "REQUEST", summary: "" } : null;
    case "FARE_YES":
    case "FARE_NO":
      return current?.canAnswerFare && current.fare
        ? { target, step: intent.kind, summary: `يطلب ${current.name} أجرة ${current.fare.amount} لهذا الطلب.`, values: { fare: String(current.fare.minor) } }
        : null;
    case "OWN_START":
      return target.card?.canDeliverOwn ? { target, step: "OWN_START", summary: "توصله أنت بلا موصّل خارجي." } : null;
    case "WAY":
      if (current?.canSetOff) return { target, step: "OWN_WAY", summary: "خرجت بالطلب إلى المشتري." };
      return job?.status === "ACCEPTED" ? { target, step: "DRIVER_WAY", summary: `من ${job.pickup.area || job.pickup.city} إلى ${job.dropoff.area || job.dropoff.city}.` } : null;
    case "CANCEL":
      return current?.canCancel ? { target, step: "CANCEL", summary: `إلغاء التوصيل مع ${current.name}.` } : null;
    case "DRIVER_ACCEPT":
      if (job?.status !== "REQUESTED") return null;
      return { target, step: "DRIVER_ACCEPT", summary: `من ${job.pickup.area || job.pickup.city} إلى ${job.dropoff.area || job.dropoff.city}، الأجرة: ${job.fee ?? "تتفقان عليها"}.`, ...("fare" in job && !job.fee ? { blocked: "اكتب أجرتك لهذا الطلب أولًا، مثل «أجرتي 3»، ويبدأ حين يقبلها من طلبه." } : {}) };
    case "DRIVER_DECLINE":
      return job?.status === "REQUESTED" ? { target, step: "DRIVER_DECLINE", summary: `من ${job.pickup.area || job.pickup.city} إلى ${job.dropoff.area || job.dropoff.city}.${intent.reason ? ` السبب: ${DECLINE_WORDS[intent.reason] ?? ""}.` : ""}`, ...(intent.reason ? { values: { reason: intent.reason } } : {}) } : null;
    case "AT_PICKUP":
      return job?.status === "ACCEPTED" && "steps" in job ? { target, step: "DRIVER_AT_PICKUP", summary: `عند ${job.pickup.area || job.pickup.city}.` } : null;
    case "AT_DROPOFF":
      return job?.status === "ON_THE_WAY" && "steps" in job ? { target, step: "DRIVER_AT_DROPOFF", summary: `عند ${job.dropoff.area || job.dropoff.city}.` } : null;
    case "QUOTE":
      return job?.status === "REQUESTED" && "fare" in job && !(job.fee && !job.fare) ? { target, step: "DRIVER_QUOTE", summary: `أجرتك لهذا الطلب: ${intent.amount} ${currency}.`, values: { amount: intent.amount! } } : null;
    case "PROBLEM":
      return job && ["ACCEPTED", "ON_THE_WAY"].includes(job.status) && "problem" in job
        ? { target, step: "DRIVER_PROBLEM", summary: intent.problem === "ADDRESS_UNREACHABLE" ? "لم تصل إلى العنوان." : intent.problem === "VEHICLE_BREAKDOWN" ? "تعطلت مركبتك." : "وصلت ولم تجد المشتري.", values: { problem: intent.problem! } }
        : null;
    case "RETRY":
    case "RETURN":
    case "REASSIGN":
      if (!current?.canAnswerProblem || !current.problem) return null;
      if ((intent.kind === "REASSIGN") !== (current.problem.kind === "VEHICLE_BREAKDOWN") && intent.kind !== "RETURN") return null;
      return { target, step: intent.kind === "RETRY" ? "PROBLEM_RETRY" : intent.kind === "RETURN" ? "PROBLEM_RETURN" : "PROBLEM_REASSIGN", summary: `${current.problem.label}.` };
    case "EARNINGS":
      return null;
    case "DONE":
      return job && ["ACCEPTED", "ON_THE_WAY"].includes(job.status) ? { target, step: "DRIVER_DONE", summary: `الرمز الذي كتبته: ${intent.code}`, values: { code: intent.code! } } : null;
  }
}

/** Another adapter's review is waiting: its «نعم» is not ours to take. */
async function otherReviewWaiting(conversationId: string) {
  const [latest] = await db.select({ query: aiResultSets.query, expiresAt: aiResultSets.expiresAt }).from(aiResultSets).where(eq(aiResultSets.conversationId, conversationId)).orderBy(desc(aiResultSets.createdAt)).limit(1);
  const query = latest?.query as { kind?: string; action?: string; status?: string } | undefined;
  return query?.kind === "ACTION" && query.status === "PENDING" && query.action !== "DELIVERY_STEP" && Boolean(latest?.expiresAt && latest.expiresAt.getTime() > Date.now());
}

// ─── How the driver works, in their own words (item 7, DINAR_DRIVER_WORK) ─────────────────────────────────────────

type WorkIntent = { kind: "AREAS" | "HOURS" | "TYPES" | "ZONE_ON" | "ZONE_OFF" | "HEADING" | "HEADING_OFF" | "DOCUMENTS"; text?: string };
/** Pure: a driver's statement about how they work, read from the raw words. */
export function driverWorkIntentOf(raw: string): WorkIntent | undefined {
  // Matched on folded letters, taken from the person's own words (same length: only one-for-one letters fold here).
  const plain = raw.replace(/[\u064B-\u0652\u0640]/gu, "").replace(/^(?:جاسم|يا\s+جاسم)\s+/u, "").replace(/[.!؟?]+$/u, "").trim();
  const text = plain.replace(/[أإآ]/gu, "ا").replace(/ة/gu, "ه").replace(/ى/gu, "ي");
  const after = (pattern: RegExp) => {
    const found = new RegExp(pattern.source, "du").exec(text);
    const span = found?.indices?.[1];
    return span ? plain.slice(span[0], span[1]).trim() : undefined;
  };
  const areas = after(/^مناطق\s+عملي\s*[:：]?\s*(.{2,200})$/u);
  if (areas) return { kind: "AREAS", text: areas };
  const hours = after(/^(?:اوقات|ساعات)\s+عملي\s*[:：]?\s*(.{2,120})$/u);
  if (hours) return { kind: "HOURS", text: hours };
  const types = after(/^انواع\s+(?:ال)?(?:شحنات|طلبات)(?:\s+(?:التي\s+|اللي\s+)?(?:اوصلها|انقلها))?\s*[:：]?\s*(.{2,200})$/u);
  if (types) return { kind: "TYPES", text: types };
  if (/^(?:انا\s+)?(?:اشتغل|اعمل|اقبل)\s+فقط\s+(?:في|ب)\s*مناطقي$|^فقط\s+(?:في\s+)?مناطقي$/u.test(text)) return { kind: "ZONE_ON" };
  if (/^(?:انا\s+)?(?:اقبل|اشتغل|اعمل)\s+(?:من\s+|في\s+)?كل\s+(?:ال)?مدينه$/u.test(text)) return { kind: "ZONE_OFF" };
  if (/^(?:انا\s+)?(?:وصلت\s+(?:ال)?(?:بيت|دار)|الغ\s+طريق\s+(?:ال)?عوده|خلص\s+طريق\s+(?:ال)?عوده)$/u.test(text)) return { kind: "HEADING_OFF" };
  const heading = after(/^(?:انا\s+)?(?:راجع|مروح|عائد|رايح|في\s+طريق\s+عودتي|بطريقي)\s+(?:ل|الى|الي|على|ع)\s*(.{2,40})$/u);
  if (heading) return { kind: "HEADING", text: heading };
  if (/^(?:انا\s+)?(?:املك|عندي|معي)\s+(?:ال)?رخص[ةه](?:\s+قياده)?(?:\s+ساريه)?\s+و\s*(?:ال)?تامين(?:\s+ساري)?$/u.test(text)) return { kind: "DOCUMENTS" };
  return undefined;
}
const WORK_SAID: Record<WorkIntent["kind"], string> = {
  AREAS: "حفظت مناطق عملك.", HOURS: "حفظت أوقات عملك، ويراها من يطلب التوصيل.", TYPES: "حفظت أنواع الشحنات التي توصلها.",
  ZONE_ON: "لن تصلك إلا طلبات تُستلم من مناطقك.", ZONE_OFF: "تصلك طلبات مدينتك كلها ومناطقك.",
  HEADING: "ستصلك لثلاث ساعات طلبات توصيل إلى هذه المنطقة ولو من خارج مدينتك.", HEADING_OFF: "أوقفت طلبات طريق العودة.",
  DOCUMENTS: "سجّلت إقرارك بأنك تملك رخصة سارية وتأمينًا. تراجع الإدارة الوثائق قبل الاعتماد، ولا يحفظ جاسم أرقامها.",
};
/** Pure: areas said as a list; «و» joins two of them, unless the market knows a name that starts with it. */
export function splitAreas(text: string, marketId: string): string[] {
  const known = areaChoices(marketId).map((name) => fold(name));
  return text.split(/[،,\n]+/u).flatMap((part) => {
    const out: string[] = [];
    for (const piece of part.trim().split(/\s+(?=و\S)/u)) {
      const bare = piece.replace(/^و(?=\S)/u, "");
      const isKnown = (words: string) => known.some((name) => fold(words).startsWith(name));
      if (!out.length || isKnown(piece)) out.push(piece);
      else if (isKnown(bare) || /^و\s/u.test(piece)) out.push(bare);
      // A name the market does not list («حي ورود») stays one name.
      else out[out.length - 1] = `${out[out.length - 1]} ${piece}`;
    }
    return out;
  }).map((area) => area.trim()).filter(Boolean);
}
async function driverWorkTurn(input: Input, intent: WorkIntent): Promise<Turn | null> {
  let patch: DriverWorkPatch;
  if (intent.kind === "AREAS") patch = { serviceAreas: splitAreas(intent.text!, input.market.id) };
  else if (intent.kind === "HOURS") patch = { workingHoursNote: intent.text! };
  else if (intent.kind === "TYPES") {
    const kinds = orderTypesOf(intent.text!).filter((kind) => kind !== "PASSENGERS");
    if (!kinds.length) return notice("لم أتعرف على أنواع الشحنات", ["اكتبها مثل: «أنواع الشحنات: طعام، طرود، أثاث». لم يتغير شيء."], "INFO");
    patch = { shipmentTypes: kinds };
  } else if (intent.kind === "ZONE_ON" || intent.kind === "ZONE_OFF") patch = { zoneOnly: intent.kind === "ZONE_ON" };
  else if (intent.kind === "HEADING") patch = { heading: { area: intent.text!, until: new Date(Date.now() + 3 * 3_600_000) } };
  else if (intent.kind === "HEADING_OFF") patch = { heading: null };
  else patch = { documentsDeclared: true };
  try {
    const profile = await setDriverWork({ userId: input.actorId, market: input.market, patch });
    const lines = [
      intent.kind === "DOCUMENTS" && autoReviewOn() ? "سجّلت إقرارك بأنك تملك رخصة سارية وتأمينًا، على مسؤوليتك. لا يحفظ جاسم أرقامها." : WORK_SAID[intent.kind],
      `مناطقك: ${profile.serviceAreas?.length ? profile.serviceAreas.join("، ") : profile.serviceCity ?? "لم تُحدَّد"}${profile.zoneOnly ? " (فقط)" : ""}.`,
      ...(profile.workingHoursNote ? [`أوقاتك: ${profile.workingHoursNote}.`] : []),
      ...(profile.shipmentTypes?.length ? [`تنقل: ${(profile.shipmentTypes as OrderType[]).map((kind) => ORDER_TYPE_LABELS[kind] ?? kind).join("، ")}.`] : []),
      ...(profile.headingArea && profile.headingUntil && profile.headingUntil.getTime() > Date.now() ? [`في طريق عودتك إلى ${profile.headingArea}.`] : []),
    ];
    return notice("ملف عملك كسائق", lines, "INFO", profile.status === "DRAFT" ? [{ label: "أكمل التسجيل", message: "سجلني سائق" }] : undefined);
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status && status < 500 && error instanceof Error) return notice("لم يتغير ملف عملك", [error.message], "REFUSED");
    throw error;
  }
}

// ─── The merchant's deliveries at once (item 8, DINAR_MERCHANT_DISPATCH) ─────────────────────────────────────────

const DISPATCH = /^(?:وزع|وزعلي|وزع\s+لي|ابعث|ارسل|اطلب)\s+(?:كل\s+)?(?:طلباتي|الطلبات|طلبات\s+اليوم)(?:\s+(?:علي|على|ل)\s*(?:ال)?(?:سائقين|موصلين|سواقين|توصيل))?$|^(?:ابعتلي|ابعثلي|اطلب)\s+(?:سائقين|موصلين)\s+(?:ل|لكل\s+)?(?:طلباتي|الطلبات)$/u;
const DAY = /^(?:ملخص|وضع|حاله)\s+(?:ال)?توصيل(?:\s+(?:اليوم|طلباتي))?$|^(?:وين|شو\s+صار\s+ب|ما\s+حال)\s*(?:ال)?(?:طلبات|طلباتي)(?:\s+اليوم)?$|^(?:ال)?طلبات\s+(?:ال)?متاخره$/u;
const minutes = (iso: string) => Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
const WAIT_WORD: Record<string, string> = { REQUESTED: "بلا رد منذ", ACCEPTED: "قبله ولم ينطلق منذ", ON_THE_WAY: "في الطريق منذ" };

async function merchantTurn(input: Input, text: string): Promise<Turn | null> {
  const plain = text.replace(/^(?:جاسم|يا\s+جاسم)\s+/u, "");
  if (DAY.test(plain)) {
    const day = await merchantDay(input.actorId, input.market);
    const total = day.waiting + day.accepted + day.onTheWay + day.delivered + day.needCarrier;
    if (!total) return null;
    return notice("توصيل طلباتك اليوم", [
      `بانتظار رد الموصّل: ${day.waiting}، قُبلت: ${day.accepted}، في الطريق: ${day.onTheWay}، سُلّمت: ${day.delivered}.`,
      ...(day.needCarrier ? [`تحتاج موصّلًا: ${day.needCarrier}.`] : []),
      ...(day.problems ? [`مشكلة عند الباب تنتظر قرارك: ${day.problems}.`] : []),
      ...day.late.slice(0, 3).map((row) => `«${row.title}» مع ${row.carrier}: ${WAIT_WORD[row.status]} ${minutes(row.since)} دقيقة.`),
    ], day.late.length || day.problems ? "UNAVAILABLE" : "INFO", day.needCarrier ? [{ label: "وزّع طلباتي", message: "وزع طلباتي" }] : undefined);
  }
  if (!DISPATCH.test(plain)) return null;
  const { groups, left, more } = await dispatchPlan(input.actorId, input.market);
  if (!groups.length) return notice("لا طلبات تنتظر موصّلًا", [left.length ? `${left.length} ${left.length === 1 ? "طلب" : "طلبات"} بلا موصّل متاح لمنطقته الآن.` : "كل طلباتك لها توصيل أو لا تحتاجه. لم يتغير شيء."], "INFO");
  const plan = groups.flatMap((group) => group.orders.map((order) => ({ orderId: order.orderId, option: group.carrier.id, fee: group.carrier.fee })));
  const summary = groups.map((group) => `${group.area}: ${group.orders.length} ${group.orders.length === 1 ? "طلب" : "طلبات"} ← ${group.carrier.name}${group.carrier.fee ? ` (${group.carrier.fee})` : ""}`).join("\n");
  try {
    const review = await createPendingAction({
      conversationId: input.conversationId, actorId: input.actorId, market: input.market,
      proposal: {
        action: "DELIVERY_DISPATCH", targetResource: `dispatch:${input.actorId}:${input.market.id}`,
        structuredInput: { plan: { value: JSON.stringify(plan), source: "DINAR_DERIVED" }, summary: { value: summary, source: "DINAR_DERIVED" } },
        missingFields: [], requiresConfirmation: true,
      },
    });
    return notice(`توزيع ${plan.length} ${plan.length === 1 ? "طلب" : "طلبات"} على ${groups.length} ${groups.length === 1 ? "موصّل" : "موصّلين"}`,
      [...review.lines, ...(left.length ? [`بلا موصّل متاح: ${left.map((row) => `«${row.title}»`).join("، ").slice(0, 120)}.`] : []), ...(more ? ["هذه أقدم 30 طلبًا، وبعدها طلبات أخرى توزّعها بعد هذه."] : []), "لم يتغير شيء بعد."], "INFO",
      [{ label: "تأكيد", message: "نعم" }, { label: "إلغاء", message: "إلغاء" }], { resultSetId: review.actionId, query: { kind: "ACTION_REVIEW" } });
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status && status < 500 && error instanceof Error) return notice("تعذر تجهيز التوزيع", [`${error.message}. لم يتغير شيء.`], "REFUSED");
    throw error;
  }
}

// ─── A store's fixed driver by typing or voice («سائقي الثابت سامر من 4 إلى 10 مساءً») ──────────────────────────
const EVENING = /^(?:مساء|مساءا|العصر|بالليل|الليل|ليلا|بعد\s+الظهر|الظهر)$/u;
const MORNING = /^(?:صباحا|صباح|الصبح|الصباح|بالصبح)$/u;
const FIXED_SET = /^سائقي\s+الثابت\s+(.+?)\s+من\s+(?:الساعه\s+)?(\d{1,2})(?::(\d{2}))?(?:\s+(صباحا|صباح|الصبح|الصباح|بالصبح|مساء|مساءا|العصر|بالليل|الليل|ليلا|الظهر))?\s+(?:الي|حتي|لل|ل)\s*(?:الساعه\s+)?(\d{1,2})(?::(\d{2}))?(?:\s+(صباحا|صباح|الصبح|الصباح|بالصبح|مساء|مساءا|العصر|بالليل|الليل|ليلا|الظهر))?$/u;
const FIXED_CLEAR = /^(?:الغ|الغي|احذف|اوقف|شيل)\s+(?:ال)?سائق(?:ي)?\s+الثابت$/u;
const FIXED_SHOW = /^(?:(?:مين|من)\s+)?سائقي\s+الثابت\s*[؟?]?$/u;
const digits = (text: string) => text.replace(/[٠-٩]/gu, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));
/** Pure: the hours a seller said, as minutes of the day; an evening word after the end also moves the start. */
export function fixedHoursOf(text: string): { name: string; from: number; to: number } | null {
  const match = FIXED_SET.exec(digits(fold(text)).replace(/[.،]+$/u, ""));
  if (!match) return null;
  const [, name, h1, m1, p1, h2, m2, p2] = match;
  // «2 بالليل» is two after midnight; «10 بالليل» is ten in the evening.
  if (Number(m1 ?? 0) > 59 || Number(m2 ?? 0) > 59) return null;
  const at = (hour: number, word?: string) => (word && /ليل/u.test(word) && (hour < 5 || hour === 12) ? hour % 12 : word && EVENING.test(word) && hour < 12 ? hour + 12 : word && MORNING.test(word) && hour === 12 ? 0 : hour);
  let to = at(Number(h2), p2);
  let from = at(Number(h1), p1);
  if (!p1 && p2 && EVENING.test(p2) && from < 12 && from + 12 < to) from += 12;
  if (from > 23 || to > 23) return null;
  return { name: name!.trim(), from: from * 60 + Number(m1 ?? 0), to: to * 60 + Number(m2 ?? 0) };
}
async function fixedDriverTurn(input: Input, raw: string): Promise<Turn | null> {
  const text = fold(raw).replace(/[؟?.،]+$/u, "");
  if (FIXED_CLEAR.test(text)) {
    await clearFixedDriver(input.actorId);
    return notice("ألغيت السائق الثابت", ["يعود اقتراح الموصّل كما كان: الأنسب لكل طلب."]);
  }
  if (FIXED_SHOW.test(text)) {
    const view = await fixedDriverView(input.actorId, input.market);
    return notice(view ? `سائقك الثابت: ${view.name}` : "لا سائق ثابت لمتجرك", view ? [`${view.hours}. ${view.now ? "هو المقترح الأول الآن." : "خارج ساعاته الآن، فيُقترح الأنسب لكل طلب."}`] : ["قل مثلًا: «سائقي الثابت سامر من 4 إلى 10 مساءً»، من سائق وصّل لك من قبل."]);
  }
  const wanted = fixedHoursOf(raw);
  if (!wanted) return null;
  try {
    const saved = await setFixedDriver({ sellerId: input.actorId, market: input.market, ...wanted });
    return notice(`${saved.name} سائقك الثابت ${saved.hours}`, ["في هذه الساعات أقترحه أولًا لطلباتك، وفي «وزّع طلباتي». يقبل كل طلب بنفسه كالعادة.", "لإلغائه قل: «ألغِ السائق الثابت»."], "INFO");
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status && status < 500 && error instanceof Error) return notice("لم أحفظ السائق الثابت", [error.message], "REFUSED");
    throw error;
  }
}

// ─── Several stores in one trip («اجمع طلباتي في مشوار واحد»), or each on its own ─────────────────────────────────
const COMBINE = /^(?:اجمع|اجمعلي|اجمع\s+لي|وصل|وصلي)\s+طلباتي(?:\s+(?:في|ب)\s*مشوار\s+واحد|\s+مع\s+بعض)?$|^مشوار\s+واحد\s+(?:ل|لكل\s+)طلباتي$/u;
const EACH = /^(?:اجمع\s+)?طلباتي\s+كل\s+(?:طلب|واحد)\s+(?:وحده|لحاله|لوحده)$|^كل\s+طلب\s+(?:وحده|لحاله|لوحده)$/u;
async function combinedTurn(input: Input, text: string): Promise<Turn | null> {
  const plain = fold(text).replace(/[؟?.،]+$/u, "");
  const each = EACH.test(plain);
  if (!each && !COMBINE.test(plain)) return null;
  const { together, separate, left, address } = await combinedPlan(input.actorId, input.market);
  const leftLine = left.length ? [`بلا موصّل الآن: ${left.map((row) => `«${row.title}» (${row.why})`).join("، ").slice(0, 160)}.`] : [];
  if (!separate.length) return notice("لا طلبات تنتظر من ينقلها", [...(leftLine.length ? leftLine : ["كل طلباتك لها توصيل أو لا تحتاجه."]), "لم يتغير شيء."], "INFO");
  const one = !each && together;
  const to = address ? { address } : {};
  const plan = one ? together!.orders.map((order) => ({ orderId: order.orderId, option: together!.carrier.id, ...to })) : separate.map((row) => ({ orderId: row.orderId, option: row.carrier.id, fee: row.carrier.fee, ...to }));
  const summary = one
    ? `مشوار واحد مع ${together!.carrier.name}: ${together!.orders.length} طلبات من ${new Set(together!.orders.map((order) => order.store)).size} متاجر${together!.carrier.fee ? ` (${together!.carrier.fee})` : ""}`
    : separate.map((row) => `«${row.title}» من ${row.store} ← ${row.carrier.name}${row.carrier.fee ? ` (${row.carrier.fee})` : ""}`).join("\n");
  const review = await createPendingAction({
    conversationId: input.conversationId, actorId: input.actorId, market: input.market,
    proposal: {
      action: "DELIVERY_DISPATCH", targetResource: `dispatch:${input.actorId}:${input.market.id}`,
      structuredInput: { plan: { value: JSON.stringify(plan), source: "DINAR_DERIVED" }, summary: { value: summary, source: "DINAR_DERIVED" } },
      missingFields: [], requiresConfirmation: true,
    },
  });
  const choices = [{ label: "تأكيد", message: "نعم" }, ...(one ? [{ label: "كل طلب وحده", message: "كل طلب وحده" }] : []), { label: "إلغاء", message: "إلغاء" }];
  return notice(one ? `${together!.orders.length} طلبات في مشوار واحد` : `${separate.length} ${separate.length === 1 ? "طلب" : "طلبات"}، كل طلب مع موصّله`,
    [...review.lines, ...(address ? [`إلى عنوانك المحفوظ: ${address.area}، ${address.city}.`] : []), ...(!one && !each && separate.length > 1 ? ["لا يوجد سائق واحد يصل لكل هذه المتاجر الآن، فاقترحت لكل طلب موصّله."] : []), ...leftLine, "لا أقدّر وقت الوصول. لم يتغير شيء بعد."],
    "INFO", choices, { resultSetId: review.actionId, query: { kind: "ACTION_REVIEW" } });
}

export async function executeDeliveryControlTurn(input: Input, text: string, env: NodeJS.ProcessEnv = process.env): Promise<Turn | null> {
  if (compoundTasksOn(env)) {
    const combined = await combinedTurn(input, input.message ?? text);
    if (combined) return combined;
  }
  if (fixedDriverOn(env)) {
    const fixed = await fixedDriverTurn(input, input.message ?? text);
    if (fixed) return fixed;
  }
  if (merchantDispatchOn(env)) {
    const merchant = await merchantTurn(input, text);
    if (merchant) return merchant;
  }
  if (driverWorkOn(env)) {
    const work = driverWorkIntentOf(input.message);
    if (work) return driverWorkTurn(input, work);
  }
  if (!deliveryChatOn(env)) return null;
  const intent = deliveryIntentOf(text, input.message);
  if (!intent) return null;
  if (intent.kind === "EARNINGS") return earningsTurn(input, env);
  if (await otherReviewWaiting(input.conversationId)) return null;
  const targets = (await chatDeliveryTargets(input.actorId, input.market)).filter((target) => !intent.ref || target.orderId.toLowerCase().startsWith(intent.ref.toLowerCase()));
  const fits = targets.map((target) => fitOf(intent, target, input.market.currencyCode)).filter((fit): fit is Fit => fit !== null);
  // Nothing of this person's fits: let the other adapters read the sentence (the older courier fare among them).
  if (!fits.length) return intent.ref ? notice(`لا يوجد توصيل للطلب #${intent.ref} ينتظر هذه الخطوة`, ["تحقق من رقم الطلب في «طلباتي». لم يتغير شيء."], "REFUSED", [{ label: "طلباتي", message: "طلباتي" }]) : null;
  if (fits.length > 1) {
    const words = input.message.trim().replace(/\s+#?[0-9a-f]{8}$/u, "").slice(0, 60);
    return notice(`أي طلب تقصد؟ عندك ${fits.length} طلبات`, fits.slice(0, 5).map((fit) => `#${short(fit.target.orderId)} ${fit.target.title}`.slice(0, 80)), "INFO",
      fits.slice(0, 5).map((fit) => ({ label: `#${short(fit.target.orderId)} ${fit.target.title}`.slice(0, 60), message: `${words} #${short(fit.target.orderId)}` })));
  }
  const fit = fits[0]!;
  if (fit.blocked) return notice(`${LABEL[fit.step]}: «${fit.target.title}»`, [fit.blocked, "لم يتغير شيء."], "INFO");
  const values = { ...(fit.values ?? {}) };
  let summary = fit.summary;
  if (fit.step === "REQUEST") {
    // The carrier Jassim suggests, chosen by code from the same list the card shows.
    const place = fit.target.card?.needsAddress ? fit.target.card.place : null;
    if (fit.target.card?.needsAddress && !place?.details) return notice(`${LABEL.REQUEST}: «${fit.target.title}»`, ["اكتب عنوان التوصيل في بطاقة الطلب أولًا. لم يتغير شيء."], "INFO");
    const list = await carrierOptions({ actorId: input.actorId, orderId: fit.target.orderId, market: input.market, ...(place ? { city: place.city, area: place.area } : {}) });
    const chosen = list.options.find((option) => option.id === list.suggested?.id && !option.asks.length) ?? list.options.find((option) => !option.asks.length);
    if (!chosen) return notice(`${LABEL.REQUEST}: «${fit.target.title}»`, ["لا يوجد موصّل متاح الآن يكفيه ما عندي من بيانات. افتح بطاقة الطلب لترى الخيارات. لم يتغير شيء."], "INFO");
    values.option = chosen.id;
    if (place) values.address = JSON.stringify(place);
    summary = `سأطلب التوصيل من ${chosen.name}${chosen.fee ? `، ${chosen.fee}` : ""}. ${list.payer === "BUYER" ? "تدفع أجرته أنت" : "أنت من يدفع أجرته"} مباشرة.${list.collect ? ` يستلم من المشتري ${list.collect} ويسلّمها للبائع.` : ""}`;
  }
  try {
    const review = await createPendingAction({
      conversationId: input.conversationId,
      actorId: input.actorId,
      market: input.market,
      proposal: {
        action: "DELIVERY_STEP",
        targetResource: `delivery:${fit.target.orderId}`,
        structuredInput: {
          step: { value: fit.step, source: "USER_DECLARED" },
          summary: { value: summary, source: "DINAR_DERIVED" },
          ...Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value, source: key === "amount" || key === "code" ? "USER_DECLARED" : "DINAR_DERIVED" }])),
        },
        missingFields: [],
        requiresConfirmation: true,
      },
    });
    return notice(`${LABEL[fit.step]}: «${fit.target.title}» #${short(fit.target.orderId)}`, [...review.lines.slice(1), "لم يتغير شيء بعد."], "INFO",
      [{ label: "تأكيد", message: "نعم" }, { label: "إلغاء", message: "إلغاء" }],
      { resultSetId: review.actionId, query: { kind: "ACTION_REVIEW" } });
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status && status < 500 && error instanceof Error) return notice(`تعذر تجهيز ${LABEL[fit.step]}`, [`${error.message}. لم يتغير شيء.`], "REFUSED");
    throw error;
  }
}

/** «دخلي اليوم»: read only, from the driver's own accepted fares; nothing is made up, nothing is paid by Jassim. */
async function earningsTurn(input: Input, env: NodeJS.ProcessEnv): Promise<Turn | null> {
  if (!deliveryProblemsOn(env)) return null;
  const day = await driverDayOf(input.actorId, input.market);
  if (!day.delivered && !day.open) return null;
  return notice("توصيلاتك في آخر 24 ساعة", [
    `سلّمت ${day.delivered} ${day.delivered === 1 ? "طلبًا" : "طلبات"}.`,
    day.total ? `مجموع الأجور التي قبلها أصحاب ${day.priced === 1 ? "طلب" : "طلبات"} منها: ${day.total}، تُدفع لك مباشرة ولا يمسكها جاسم.` : "لا أجرة مثبتة لها في جاسم: اتفقت عليها مع أصحابها مباشرة.",
    ...(day.open ? [`عندك ${day.open} ${day.open === 1 ? "توصيل مفتوح" : "توصيلات مفتوحة"} في طلبات التوصيل.`] : []),
  ], "INFO");
}

const DONE_LINE: Record<DeliveryStep, string> = {
  REQUEST: "طلبت التوصيل. تتابع ردّه في بطاقة الطلب.",
  FARE_YES: "قبلت الأجرة وبدأ التوصيل.",
  FARE_NO: "رفضت الأجرة. اختر موصّلًا غيره من بطاقة الطلب أو قل «ابعتلي سائق».",
  OWN_START: "صار التوصيل عليك. قل «خرجت للتوصيل» حين تخرج.",
  OWN_WAY: "وصل للمشتري أن الطلب خرج إليه. عند التسليم خذ رمز الاستلام منه.",
  CANCEL: "ألغيت التوصيل.",
  DRIVER_ACCEPT: "قبلت التوصيل. العنوان ورقم الهاتف في طلبات التوصيل.",
  DRIVER_DECLINE: "اعتذرت عن التوصيل.",
  DRIVER_QUOTE: "أرسلت أجرتك، ويبدأ التوصيل حين يقبلها.",
  DRIVER_WAY: "سجّلت أنك في الطريق.",
  DRIVER_DONE: "سجّلت التسليم.",
  DRIVER_AT_PICKUP: "أبلغت البائع أنك عنده.",
  DRIVER_AT_DROPOFF: "أبلغت المشتري أنك عند العنوان. خذ منه رمز التسليم.",
  DRIVER_PROBLEM: "أبلغت المشتري والبائع. انتظر قرار البائع، ولا تسلّم الطلب لغيره.",
  PROBLEM_RETRY: "طلبت من السائق المحاولة مرة ثانية.",
  PROBLEM_RETURN: "طلبت إرجاع الطلب إليك، وانتهى التوصيل بأنه لم يُسلَّم.",
  PROBLEM_REASSIGN: "أنهيت توصيل السائق الأول. اختر البديل من بطاقة الطلب أو قل «ابعتلي سائق».",
};

/** «نعم» or «إلغاء» on this adapter's newest review. */
export async function decideDeliveryStep(input: Input, decision: "CONFIRM" | "CANCEL"): Promise<Turn | null> {
  const [latest] = await db.select().from(aiResultSets).where(and(eq(aiResultSets.conversationId, input.conversationId))).orderBy(desc(aiResultSets.createdAt)).limit(1);
  const query = latest?.query as { kind?: string; ownerId?: string; action?: string; status?: string; structuredInput?: Record<string, { value: unknown }> } | undefined;
  if (!latest || query?.kind !== "ACTION" || query.ownerId !== input.actorId || (query.action !== "DELIVERY_STEP" && query.action !== "DELIVERY_DISPATCH")) return null;
  if (query.status !== "PENDING") return notice("تمت معالجة هذه الخطوة من قبل", ["لم يتغير شيء."]);
  // A review made while the feature was on is not carried out once it is switched off.
  if (decision === "CONFIRM" && (query.action === "DELIVERY_STEP" ? !deliveryChatOn() : !merchantDispatchOn() && !compoundTasksOn())) return notice("هذه الخطوة غير متاحة الآن", ["لم يتغير شيء."], "UNAVAILABLE");
  if (query.action === "DELIVERY_DISPATCH") {
    const outcome = await confirmPendingAction({ actionId: latest.id, actorId: input.actorId, market: input.market, decision });
    if (outcome.status === "CANCELLED") return notice("أُلغي التوزيع", ["لم يتغير شيء."]);
    if (outcome.status !== "CONFIRMED") return notice("لم يتم التوزيع", ["message" in outcome ? String(outcome.message) : "راجع طلباتك من جديد.", "لم يتغير شيء."], "REFUSED");
    const result = (outcome as { result?: { sent?: string[]; failed?: { why: string }[] } }).result ?? {};
    return notice(`أُرسل ${result.sent?.length ?? 0} ${(result.sent?.length ?? 0) === 1 ? "طلب" : "طلبات"} للموصّلين`, [
      "يقبل كل موصّل طلبه أو يعتذر، وتتابع كل طلب في بطاقته.",
      ...(result.failed?.length ? [`لم يُرسل ${result.failed.length}: ${result.failed[0]!.why}`] : []),
    ], "INFO", [{ label: "ملخص التوصيل", message: "ملخص التوصيل اليوم" }]);
  }
  const step = String(query.structuredInput?.step?.value ?? "") as DeliveryStep;
  const label = LABEL[step] ?? "الخطوة";
  const outcome = await confirmPendingAction({ actionId: latest.id, actorId: input.actorId, market: input.market, decision });
  if (outcome.status === "CONFIRMED") return notice(`تم ${label}`, [DONE_LINE[step] ?? "تم."], "INFO", [{ label: "طلباتي", message: "طلباتي" }]);
  if (outcome.status === "CANCELLED") return notice(`أُلغي ${label}`, ["لم يتغير شيء."]);
  if (outcome.status === "REVIEW_REQUIRED")
    return notice(`تغيّر التوصيل، راجع ${label} من جديد`, [...outcome.review.lines, "لم يتغير شيء بعد."], "INFO", [{ label: "تأكيد", message: "نعم" }, { label: "إلغاء", message: "إلغاء" }], { resultSetId: outcome.review.actionId, query: { kind: "ACTION_REVIEW" } });
  return notice(`لم يتم ${label}`, [`${outcome.message}${/لم يتغير/u.test(outcome.message) ? "" : " لم يتغير شيء."}`], "REFUSED");
}
