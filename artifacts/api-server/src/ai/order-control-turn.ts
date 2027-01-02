/**
 * Order steps from the one Jassim conversation (owner request 2026-12-30, batch 2 of
 * «تحكّم جاسم الكامل», flag DINAR_CHAT_FULL_CONTROL, off by default):
 *  - seller: «اقبل الطلب», «ارفض الطلب», «رمز التسليم 1234», «تم البيع بدون رمز»;
 *  - buyer: «ألغِ طلبي», «استلمت طلبي»;
 *  - either party: «الصفقة ما تمت».
 *
 * Every step reaches the other party and cannot be taken back, so it is an F0 pending action
 * (ORDER_STEP): the server shows what will happen, the person confirms with «نعم» or the card's
 * button, and the step then runs through the same authority as the order card's buttons, with
 * ownership and state re-checked. The order is the person's own, named by «#رقم» or, when only
 * one fits, the one waiting for this step. Anything else returns null.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { ProductControlPayload } from "@workspace/api-zod/conversation-runtime";
import { aiResultSets, db, orders } from "@workspace/db";
import type { marketFor } from "../lib/markets";
import { confirmPendingAction, createPendingAction } from "./action-foundation";
import { fullControlEnabled } from "./settings-control-turn";
import type { ToolResult } from "./tool-registry";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Turn = { tool: string; version: number; result: ToolResult };
type Input = { conversationId: string; message: string; market: Market; actorId: string };

export const ORDER_STEPS = ["ACCEPT", "DECLINE", "CANCEL", "RECEIVED", "HANDOVER_CODE", "SOLD_WITHOUT_CODE", "NOT_COMPLETED", "SHARE_PHONE", "SHARE_WHATSAPP", "STOP_SHARING", "FARE_PROPOSE", "FARE_ACCEPT"] as const;
export type OrderStep = (typeof ORDER_STEPS)[number];

const OPEN = ["CREATED", "PAYMENT_PENDING", "PAID", "ACCEPTED", "IN_PROGRESS", "SELLER_MARKED_DELIVERED"] as const;

/** Who may take each step, in which order states (the authority re-checks both). */
export const STEP_RULES: Record<OrderStep, { role: "SELLER" | "BUYER" | "EITHER"; statuses: readonly string[]; label: string }> = {
  ACCEPT: { role: "SELLER", statuses: ["CREATED"], label: "قبول الطلب" },
  DECLINE: { role: "SELLER", statuses: ["CREATED"], label: "رفض الطلب" },
  CANCEL: { role: "BUYER", statuses: ["CREATED"], label: "إلغاء الطلب" },
  RECEIVED: { role: "BUYER", statuses: ["ACCEPTED", "IN_PROGRESS", "SELLER_MARKED_DELIVERED"], label: "تأكيد الاستلام" },
  HANDOVER_CODE: { role: "SELLER", statuses: ["ACCEPTED", "IN_PROGRESS", "SELLER_MARKED_DELIVERED"], label: "تسجيل البيع برمز التسليم" },
  SOLD_WITHOUT_CODE: { role: "SELLER", statuses: ["ACCEPTED", "IN_PROGRESS", "SELLER_MARKED_DELIVERED"], label: "تسجيل البيع بدون رمز" },
  NOT_COMPLETED: { role: "EITHER", statuses: ["ACCEPTED", "IN_PROGRESS", "SELLER_MARKED_DELIVERED"], label: "الإبلاغ أن الصفقة لم تتم" },
  // Batch 3: contact details and the courier's fare (the authorities re-check every rule).
  SHARE_PHONE: { role: "EITHER", statuses: OPEN, label: "مشاركة رقمك" },
  SHARE_WHATSAPP: { role: "EITHER", statuses: OPEN, label: "مشاركة رقمك وواتساب" },
  STOP_SHARING: { role: "EITHER", statuses: [...OPEN, "COMPLETED", "CANCELLED", "DISPUTED"], label: "إيقاف مشاركة رقمك" },
  FARE_PROPOSE: { role: "BUYER", statuses: OPEN, label: "اقتراح أجرة التوصيل" },
  FARE_ACCEPT: { role: "BUYER", statuses: OPEN, label: "قبول أجرة التوصيل" },
};

export const STEP_EFFECT: Record<OrderStep, string> = {
  ACCEPT: "يصل للمشتري أنك قبلت، ويظهر له وحده رمز تسليم من أربعة أرقام. لا تسلّم قبل استلام المبلغ والرمز معًا.",
  DECLINE: "يُلغى الطلب ويعود المخزون، ويصل للمشتري أنك رفضته. لا يمكن التراجع.",
  CANCEL: "يُلغى طلبك ويعود المخزون، ويصل للبائع أنك ألغيته. لا يمكن التراجع.",
  RECEIVED: "تؤكد أنك استلمت الطلب. تُغلق الصفقة حين يؤكد البائع البيع أيضًا. لا يمكن التراجع.",
  HANDOVER_CODE: "يُسجَّل البيع بالرمز الذي أعطاك إياه المشتري. الرمز الخاطئ يُحسب محاولة من خمس.",
  SOLD_WITHOUT_CODE: "يُسجَّل أنك بعت وسلّمت بدون رمز، وتكتمل الصفقة حين يؤكد المشتري الاستلام. لا يمكن التراجع.",
  NOT_COMPLETED: "يُسجَّل أن الصفقة لم تتم ويصل ذلك للطرف الآخر. لا يمكن التراجع.",
  SHARE_PHONE: "يظهر رقم هاتف حسابك للطرف الآخر في هذا الطلب وحده. تستطيع إيقافه بكلمة.",
  SHARE_WHATSAPP: "يظهر رقم هاتف حسابك للطرف الآخر في هذا الطلب، ويستطيع مراسلتك عليه بواتساب. تستطيع إيقافه بكلمة.",
  STOP_SHARING: "يتوقف ظهور رقمك للطرف الآخر في هذا الطلب.",
  FARE_PROPOSE: "يصل اقتراح الأجرة للمندوب، ولا تُثبَّت إلا بموافقته. الأجرة تُدفع للمندوب نفسه خارج جاسم.",
  FARE_ACCEPT: "تُثبَّت أجرة المندوب التي اقترحها لهذا الطلب. الأجرة تُدفع للمندوب نفسه خارج جاسم.",
};

// ─── Words (normalized: folded letters, ة→ه, no punctuation) ─────────────────

const REF = String.raw`(?:\s+(?:رقم\s+)?#?([0-9a-f]{8}))?`;
const ORDER = String.raw`(?:ال)?(?:طلب|طلبيه|اوردر)`;
const PATTERNS: [OrderStep, RegExp][] = [
  ["ACCEPT", new RegExp(`^(?:اقبل|اقبله|وافق\\s+علي|قبول)\\s+${ORDER}(?:\\s+(?:الجديد|الاخير))?${REF}$`, "u")],
  ["DECLINE", new RegExp(`^(?:ارفض|ارفضه|رفض)\\s+${ORDER}(?:\\s+(?:الجديد|الاخير))?${REF}$`, "u")],
  ["CANCEL", new RegExp(`^(?:الغ|الغي|الغاء|كنسل)\\s+(?:طلبي|${ORDER}\\s+(?:تبعي|حقي|اللي\\s+طلبته))${REF}$`, "u")],
  ["RECEIVED", new RegExp(`^(?:انا\\s+)?(?:استلمت|وصلني|وصلتني)\\s+(?:طلبي|${ORDER}\\s+(?:تبعي|حقي))${REF}$|^(?:انا\\s+)?وصلني\\s+${ORDER}${REF}$`, "u")],
  ["SOLD_WITHOUT_CODE", new RegExp(`^(?:تم|سجل)\\s+(?:ال)?بيع\\s+(?:بدون|بلا|من\\s+غير)\\s+(?:ال)?(?:رمز|كود)${REF}$`, "u")],
  ["NOT_COMPLETED", new RegExp(`^(?:ال)?(?:صفقه|طلب|بيعه)\\s+(?:ما|لم)\\s+(?:تمت|تتم|تم|اكتملت|تكتمل|صارت)${REF}$|^(?:ما|لم)\\s+(?:تمت|تتم)\\s+(?:ال)?(?:صفقه|عمليه|بيعه)${REF}$`, "u")],
  ["SHARE_WHATSAPP", new RegExp(`^(?:شارك|ارسل|ابعث|اعط|اعطي)\\s+(?:(?:رقمي|جوالي|هاتفي)\\s+و\\s*)?(?:واتساب|واتسابي|الواتساب)(?:\\s+(?:مع|ل|لل)\\s*(?:ال)?(?:بائع|مشتري|زبون|عميل))?${REF}$`, "u")],
  ["SHARE_PHONE", new RegExp(`^(?:شارك|ارسل|ابعث|اعط|اعطي)\\s+(?:رقمي|جوالي|هاتفي|رقم\\s+(?:جوالي|هاتفي))(?:\\s+(?:مع|ل|لل)\\s*(?:ال)?(?:بائع|مشتري|زبون|عميل))?${REF}$`, "u")],
  ["STOP_SHARING", new RegExp(`^(?:اوقف|وقف|الغ|الغي|اخف|اخفي)\\s+(?:مشاركه\\s+)?(?:رقمي|جوالي|هاتفي|رقم\\s+(?:جوالي|هاتفي))(?:\\s+(?:مع|عن)\\s*(?:ال)?(?:بائع|مشتري|زبون|عميل))?${REF}$`, "u")],
  ["FARE_ACCEPT", new RegExp(`^(?:اقبل|وافق\\s+علي|موافق\\s+علي)\\s+(?:ال)?اجره(?:\\s+(?:ال)?(?:توصيل|مندوب|سائق))?${REF}$`, "u")],
];
const FARE = /^(?:اقترح|اعرض|حط|ضع)\s+(?:ال)?اجره\s+(?:ال)?(?:توصيل|مندوب|سائق)\s+(\d+(?:\.\d{1,3})?)(?:\s+(?:دينار|دنانير|دولار|ريال|درهم))?(?:\s+(?:لل)?(?:طلب\s+)?#?([0-9a-f]{8}))?$/u;
const HANDOVER = /^(?:(?:رمز|كود)\s+(?:ال)?(?:تسليم|استلام)(?:\s+(?:هو|هي))?|تم\s+(?:ال)?بيع\s+(?:ب)?(?:ال)?(?:رمز|كود)?)\s*(\d{4})(?:\s+(?:لل)?(?:طلب\s+)?#?([0-9a-f]{8}))?$/u;

export function orderStepRequest(text: string): { step: OrderStep; ref?: string; code?: string; amount?: string } | undefined {
  const handover = HANDOVER.exec(text);
  if (handover) return { step: "HANDOVER_CODE", code: handover[1], ...(handover[2] ? { ref: handover[2] } : {}) };
  const fare = FARE.exec(text);
  if (fare) return { step: "FARE_PROPOSE", amount: fare[1], ...(fare[2] ? { ref: fare[2] } : {}) };
  for (const [step, pattern] of PATTERNS) {
    const match = pattern.exec(text);
    const ref = match?.slice(1).find((group) => group && /^[0-9a-f]{8}$/u.test(group));
    if (match) return { step, ...(ref ? { ref } : {}) };
  }
  return undefined;
}

// ─── Turn shapes ─────────────────────────────────────────────────────────────

function controlTurn(control: ProductControlPayload, prompt: string, options: { resultSetId?: string; query?: Record<string, unknown> } = {}): Turn {
  return {
    tool: "productControl",
    version: 1,
    result: { kind: "SURFACE", surface: control.view, resultSetId: options.resultSetId ?? randomUUID(), prompt, query: options.query ?? {}, listings: [], control: ProductControlPayload.parse(control) },
  };
}
function notice(title: string, lines: string[], tone: "INFO" | "UNAVAILABLE" | "REFUSED" = "INFO", options?: { label: string; message: string }[], extra: { resultSetId?: string; query?: Record<string, unknown> } = {}): Turn {
  return controlTurn({ view: "CONTROL_NOTICE", tone, title, lines: lines.slice(0, 6), ...(options?.length ? { options: options.slice(0, 6) } : {}) }, [title, ...lines].join(" "), extra);
}
const short = (id: string) => id.slice(0, 8);
const titleOf = (row: { data: Record<string, any> }) => String(row.data?.listingTitle ?? "").slice(0, 60) || "طلب";

// ─── Resolution ──────────────────────────────────────────────────────────────

async function candidates(actorId: string, step: OrderStep, marketId: string, ref?: string) {
  const rule = STEP_RULES[step];
  const role =
    rule.role === "SELLER" ? eq(orders.sellerId, actorId) : rule.role === "BUYER" ? eq(orders.buyerId, actorId) : or(eq(orders.sellerId, actorId), eq(orders.buyerId, actorId));
  const rows = await db
    .select({ id: orders.id, status: orders.status, data: orders.data, buyerId: orders.buyerId, sellerId: orders.sellerId })
    .from(orders)
    .where(and(role, eq(orders.marketId, marketId), inArray(orders.status, [...rule.statuses])))
    .orderBy(desc(orders.createdAt))
    .limit(20);
  return ref ? rows.filter((row) => row.id.startsWith(ref)) : rows;
}

/** Another adapter's review is waiting: its «الغ الطلب» or «نعم» is not ours to take. */
async function otherReviewWaiting(conversationId: string) {
  const [latest] = await db.select({ query: aiResultSets.query, expiresAt: aiResultSets.expiresAt }).from(aiResultSets).where(eq(aiResultSets.conversationId, conversationId)).orderBy(desc(aiResultSets.createdAt)).limit(1);
  const query = latest?.query as { kind?: string; action?: string; status?: string } | undefined;
  return query?.kind === "ACTION" && query.status === "PENDING" && query.action !== "ORDER_STEP" && Boolean(latest?.expiresAt && latest.expiresAt.getTime() > Date.now());
}

/** «الغ طلبي» that no adapter took: the answer is known without a model. */
export async function nothingToCancelTurn(input: Pick<Input, "actorId" | "market">, text: string): Promise<Turn | null> {
  const request = fullControlEnabled() ? orderStepRequest(text) : undefined;
  if (request?.step !== "CANCEL" || request.ref || (await candidates(input.actorId, "CANCEL", input.market.id)).length) return null;
  return notice("لا يوجد طلب يمكن إلغاؤه الآن", ["تلغي الطلب بنفسك قبل أن يقبله البائع. إن قبله، فاتفق معه من «طلباتي»."], "INFO", [{ label: "طلباتي", message: "طلباتي" }]);
}

export async function executeOrderControlTurn(input: Input, text: string, env: NodeJS.ProcessEnv = process.env): Promise<Turn | null> {
  if (!fullControlEnabled(env)) return null;
  const request = orderStepRequest(text.replace(/^(?:جاسم|يا\s+جاسم)\s+/u, ""));
  if (!request) return null;
  if (await otherReviewWaiting(input.conversationId)) return null;
  const found = await candidates(input.actorId, request.step, input.market.id, request.ref);
  const rule = STEP_RULES[request.step];
  if (!found.length) {
    // Nothing of this person's waits for this step: let the other adapters read the sentence,
    // unless it named an order, which is a clear request that deserves a clear answer.
    if (!request.ref) return null;
    return notice(`لا يوجد طلب #${request.ref} ينتظر ${rule.label}`, ["تحقق من رقم الطلب في «طلباتي». لم يتغير شيء."], "REFUSED", [{ label: "طلباتي", message: "طلباتي" }]);
  }
  if (found.length > 1) {
    const verb = { ACCEPT: "اقبل الطلب", DECLINE: "ارفض الطلب", CANCEL: "ألغِ طلبي", RECEIVED: "استلمت طلبي", HANDOVER_CODE: `رمز التسليم ${request.code ?? ""}`.trim(), SOLD_WITHOUT_CODE: "تم البيع بدون رمز", NOT_COMPLETED: "الصفقة ما تمت", SHARE_PHONE: "شارك رقمي", SHARE_WHATSAPP: "شارك واتسابي", STOP_SHARING: "أوقف مشاركة رقمي", FARE_PROPOSE: `اقترح أجرة التوصيل ${request.amount ?? ""}`.trim(), FARE_ACCEPT: "اقبل الأجرة" }[request.step];
    return notice(`أي طلب تقصد؟ عندك ${found.length} طلبات`, found.slice(0, 5).map((row) => `#${short(row.id)} — ${titleOf(row)}`), "INFO",
      found.slice(0, 5).map((row) => ({ label: `#${short(row.id)} ${titleOf(row)}`.slice(0, 60), message: `${verb} #${short(row.id)}` })));
  }
  const order = found[0]!;
  try {
    const review = await createPendingAction({
      conversationId: input.conversationId,
      actorId: input.actorId,
      market: input.market,
      proposal: {
        action: "ORDER_STEP",
        targetResource: `order:${order.id}`,
        structuredInput: {
          step: { value: request.step, source: "USER_DECLARED" },
          ...(request.code ? { code: { value: request.code, source: "USER_DECLARED" } } : {}),
          ...(request.amount ? { amount: { value: request.amount, source: "USER_DECLARED" } } : {}),
        },
        missingFields: [],
        requiresConfirmation: true,
      },
    });
    return notice(`${rule.label}: «${titleOf(order)}» #${short(order.id)}`, [...review.lines, "لم يتغير شيء بعد."], "INFO",
      [{ label: "تأكيد", message: "نعم" }, { label: "إلغاء", message: "إلغاء" }],
      { resultSetId: review.actionId, query: { kind: "ACTION_REVIEW" } });
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status && status < 500 && error instanceof Error) return notice(`تعذر تجهيز ${rule.label}`, [`${error.message}. لم يتغير شيء.`], "REFUSED");
    throw error;
  }
}

/** «نعم» or «إلغاء» on this adapter's newest review. */
export async function decideOrderStep(input: Input, decision: "CONFIRM" | "CANCEL"): Promise<Turn | null> {
  const [latest] = await db.select().from(aiResultSets).where(eq(aiResultSets.conversationId, input.conversationId)).orderBy(desc(aiResultSets.createdAt)).limit(1);
  const query = latest?.query as { kind?: string; ownerId?: string; action?: string; status?: string; structuredInput?: Record<string, { value: unknown }> } | undefined;
  if (!latest || query?.kind !== "ACTION" || query.ownerId !== input.actorId || query.action !== "ORDER_STEP") return null;
  if (query.status !== "PENDING") return notice("تمت معالجة هذا الطلب من قبل", ["لم يتغير شيء."]);
  const step = String(query.structuredInput?.step?.value ?? "") as OrderStep;
  const label = STEP_RULES[step]?.label ?? "الخطوة";
  const outcome = await confirmPendingAction({ actionId: latest.id, actorId: input.actorId, market: input.market, decision });
  if (outcome.status === "CONFIRMED") return notice(`تم ${label}`, [STEP_DONE[step] ?? "تم."], "INFO", [{ label: "طلباتي", message: "طلباتي" }]);
  if (outcome.status === "CANCELLED") return notice(`أُلغي ${label}`, ["لم يتغير شيء."]);
  if (outcome.status === "REVIEW_REQUIRED")
    return notice(`تغيّر الطلب، راجع ${label} من جديد`, [...outcome.review.lines, "لم يتغير شيء بعد."], "INFO", [{ label: "تأكيد", message: "نعم" }, { label: "إلغاء", message: "إلغاء" }], { resultSetId: outcome.review.actionId, query: { kind: "ACTION_REVIEW" } });
  return notice(`لم يتم ${label}`, [`${outcome.message}${/لم يتغير/u.test(outcome.message) ? "" : " لم يتغير شيء."}`], "REFUSED");
}

const STEP_DONE: Record<OrderStep, string> = {
  ACCEPT: "قبلت الطلب، ووصل للمشتري. سلّم بعد استلام المبلغ ورمز التسليم.",
  DECLINE: "رفضت الطلب وعاد المخزون، ووصل ذلك للمشتري.",
  CANCEL: "ألغيت طلبك وعاد المخزون، ووصل ذلك للبائع.",
  RECEIVED: "أكدت الاستلام. تُغلق الصفقة حين يؤكد البائع البيع.",
  HANDOVER_CODE: "سجّلت البيع برمز التسليم.",
  SOLD_WITHOUT_CODE: "سجّلت البيع بدون رمز. تكتمل الصفقة حين يؤكد المشتري الاستلام.",
  NOT_COMPLETED: "سجّلت أن الصفقة لم تتم، ووصل ذلك للطرف الآخر.",
  SHARE_PHONE: "صار رقمك ظاهرًا للطرف الآخر في هذا الطلب.",
  SHARE_WHATSAPP: "صار رقمك وواتساب ظاهرين للطرف الآخر في هذا الطلب.",
  STOP_SHARING: "أوقفت ظهور رقمك في هذا الطلب.",
  FARE_PROPOSE: "أرسلت اقتراح الأجرة للمندوب، وتُثبَّت حين يوافق.",
  FARE_ACCEPT: "ثبّت أجرة المندوب لهذا الطلب.",
};
