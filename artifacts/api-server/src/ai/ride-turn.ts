/**
 * Jassim Ride by typing, voice or call (DINAR_JASSIM_RIDE): «وصلني من خلدا إلى الجبيهة», «أقبل الأجرة»,
 * «ألغِ المشوار»; the driver «أقبل المشوار», «أجرتي للمشوار 3», «وصلت للراكب», «بدأ المشوار», «انتهى المشوار».
 * Places are read by code from the market's own list of areas; each step is the same confirm card as a button.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { ProductControlPayload } from "@workspace/api-zod/conversation-runtime";
import { aiResultSets, db } from "@workspace/db";
import { areaIn } from "./places";
import type { marketFor } from "../lib/markets";
import { driverRideJobs, jassimRideOn, myRide, rideDrivers } from "../lib/rides";
import { confirmPendingAction, createPendingAction } from "./action-foundation";
import type { ToolResult } from "./tool-registry";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Turn = { tool: string; version: number; result: ToolResult };
type Input = { conversationId: string; message: string; market: Market; actorId: string };

const fold = (raw: string) => raw.trim().replace(/[أإآ]/gu, "ا").replace(/ة/gu, "ه").replace(/ى/gu, "ي").replace(/[\u064B-\u0652\u0640]/gu, "").replace(/[٠-٩]/gu, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace(/^(?:جاسم|يا\s+جاسم)\s+/u, "").replace(/[؟?.!،]+$/u, "");
const REQUEST = /^(?:وصلني|وديني|خذني|بدي\s+مشوار|ابي\s+مشوار|ابغي\s+مشوار|اريد\s+مشوار|اطلب(?:\s*لي)?\s+(?:مشوار|تاكسي|سياره)|بدي\s+تاكسي|ابي\s+تاكسي|تاكسي|مشوار)\s+من\s+(.+?)\s+(?:الي|لعند|ل|عل|علي)\s*(.+?)(?:\s+(\d)\s+(?:ركاب|اشخاص|نفرات))?(?:\s+مع\s+(.+?))?$/u;
const PASSENGER: [string, RegExp][] = [
  ["FARE_YES", /^(?:اقبل|قبلت|موافق\s+علي)\s+(?:ال)?اجره(?:\s+(?:لل)?مشوار)?$/u],
  ["FARE_NO", /^(?:ارفض|رفضت|ما\s+بدي)\s+(?:ال)?اجره(?:\s+(?:لل)?مشوار)?$/u],
  ["CANCEL", /^(?:الغ|الغي|بطلت)\s+(?:ال)?مشوار(?:ي)?$/u],
];
const DRIVER: [string, RegExp][] = [
  ["ACCEPT", /^(?:اقبل|قبلت)\s+(?:ال)?مشوار$/u],
  ["DECLINE", /^(?:اعتذر|ارفض)\s+(?:عن\s+)?(?:ال)?مشوار$/u],
  ["ARRIVED", /^(?:وصلت|انا\s+وصلت)\s+(?:لل|عند\s+ال|الي\s+ال)?راكب$/u],
  ["START", /^(?:بدا|بدات|ابدا|انطلقنا)\s+(?:ال)?مشوار$/u],
  ["DONE", /^(?:انتهي|خلص|انهيت|وصلنا)\s*(?:ال)?مشوار$|^وصلنا$/u],
];
const QUOTE = /^(?:اجرتي|سعري)\s+(?:لل)?مشوار\s*[:：]?\s*(\d{1,4}(?:[.,]\d{1,3})?)(?:\s*(?:دينار|دنانير|jod))?$/iu;
const SHOW = /^(?:مشواري|وين\s+مشواري|شو\s+صار\s+بمشواري|مشاويري)$/u;

function notice(title: string, lines: string[], tone: "INFO" | "UNAVAILABLE" | "REFUSED" = "INFO", options?: { label: string; message: string }[], extra: { resultSetId?: string; query?: Record<string, unknown> } = {}): Turn {
  const control = { view: "CONTROL_NOTICE", tone, title, lines: lines.slice(0, 6), ...(options?.length ? { options: options.slice(0, 6) } : {}) };
  return { tool: "productControl", version: 1, result: { kind: "SURFACE", surface: "CONTROL_NOTICE", resultSetId: extra.resultSetId ?? randomUUID(), prompt: [title, ...lines].join(" "), query: extra.query ?? {}, listings: [], control: ProductControlPayload.parse(control) } };
}
const refused = (error: unknown, title: string) => {
  const status = (error as { status?: number }).status;
  if (status && status < 500 && error instanceof Error) return notice(title, [`${error.message} لم يتغير شيء.`], "REFUSED");
  throw error;
};
const CONFIRM = [{ label: "تأكيد", message: "نعم" }, { label: "إلغاء", message: "إلغاء" }];

async function review(input: Input, action: "RIDE_REQUEST" | "RIDE_STEP", target: string, values: Record<string, string>, title: string, more: { lines?: string[]; options?: { label: string; message: string }[] } = {}) {
  const structuredInput = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value, source: "DINAR_DERIVED" as const }]));
  const made = await createPendingAction({ conversationId: input.conversationId, actorId: input.actorId, market: input.market, proposal: { action, targetResource: target, structuredInput, missingFields: [], requiresConfirmation: true } });
  return notice(title, [...made.lines, ...(more.lines ?? []), "لم يتغير شيء بعد."], "INFO", [...CONFIRM, ...(more.options ?? [])], { resultSetId: made.actionId, query: { kind: "ACTION_REVIEW" } });
}

/** «… وجيب لي أكل من المطعم»: a second task said with the trip. It is its own task, never part of the fare. */
const ERRAND = /\s+و(?:جيب|اشتري|اطلب|ابعث|خذ|وصل)(?:\s*لي)?\s+(.{2,60})$/u;
/** Pure: the two places and seats of a trip request, as written, and any second task said with it. */
export function rideIntentOf(message: string) {
  const text = fold(message);
  const errand = ERRAND.exec(text);
  const match = REQUEST.exec(errand ? text.slice(0, errand.index) : text);
  return match ? { from: match[1]!.trim(), to: match[2]!.trim(), seats: match[3] ? Number(match[3]) : 1, driver: match[4]?.trim() ?? null, errand: errand?.[1]?.trim() ?? null } : null;
}

export async function executeRideTurn(input: Input, env: NodeJS.ProcessEnv = process.env): Promise<Turn | null> {
  if (!jassimRideOn(env)) return null;
  const text = fold(input.message);
  const trip = rideIntentOf(input.message);
  if (trip) {
    const pickup = areaIn(input.market.id, trip.from);
    const dropoff = areaIn(input.market.id, trip.to);
    if (!pickup || !dropoff) return notice("لم أعرف المكان", [`اكتب اسم المنطقة كما تُعرف، مثل: «وصلني من خلدا إلى الجبيهة». لم أعرف: ${!pickup ? `«${trip.from}»` : `«${trip.to}»`}.`], "UNAVAILABLE");
    const drivers = await rideDrivers(input.market, pickup, [input.actorId]);
    if (!drivers.length) return notice("لا سائق نقل ركاب متاح الآن", [`لا أحد من السائقين المعتمدين لنقل الركاب متاح في ${pickup.area} الآن. جرّب بعد قليل.`], "UNAVAILABLE");
    const named = trip.driver ? drivers.find((driver) => fold(driver.name).includes(fold(trip.driver!))) : null;
    const chosen = named ?? drivers[0]!;
    const others = drivers.filter((driver) => driver !== chosen).slice(0, 3);
    try {
      return await review(input, "RIDE_REQUEST", `ride:new:${input.actorId}:${input.market.id}`, {
        pickup: JSON.stringify({ city: pickup.city, area: pickup.area }), dropoff: JSON.stringify({ city: dropoff.city, area: dropoff.area }),
        driver: chosen.id, seats: String(trip.seats),
        summary: [`من ${pickup.area} إلى ${dropoff.area}${trip.seats > 1 ? `، ${trip.seats} ركاب` : ""}`, `السائق: ${chosen.name}${chosen.note ? ` (${chosen.note})` : ""}`, ...(others.length ? [`متاح أيضًا: ${others.map((driver) => driver.name).join("، ")}. قل «… مع الاسم» لتختاره.`] : [])].join("\n"),
      }, "مشوار مع سائق معتمد لنقل الركاب", trip.errand ? {
        // Two tasks: the trip here, and the errand as its own search, so neither waits on the other.
        lines: [`ومهمتك الثانية «${trip.errand}» منفصلة عن المشوار: أبحث لك عنها وتختار من يوصلها.`],
        options: [{ label: `ابحث عن ${trip.errand}`.slice(0, 40), message: `ابحث عن ${trip.errand}` }],
      } : {});
    } catch (error) { return refused(error, "لم أجهّز المشوار"); }
  }
  const mine = await myRide(input.actorId);
  const step = PASSENGER.find(([, pattern]) => pattern.test(text))?.[0];
  if (step && mine) {
    if (step !== "CANCEL" && !(mine.fare?.state === "PROPOSED")) return notice("لا أجرة تنتظر ردك", [`مشوارك الآن: ${mine.label}.`]);
    const summary = step === "CANCEL" ? `إلغاء المشوار من ${mine.pickup.area} إلى ${mine.dropoff.area}.` : `${step === "FARE_YES" ? "قبول" : "رفض"} أجرة ${mine.driver?.name ?? "السائق"}: ${mine.fare!.amount}.${step === "FARE_NO" ? " ينتهي المشوار وتطلب غيره." : " تدفعها للسائق مباشرة."}`;
    try { return await review(input, "RIDE_STEP", `ride:${mine.id}`, { step, summary, ...(step === "FARE_YES" ? { fare: String(mine.fare!.minor) } : {}) }, step === "CANCEL" ? "إلغاء المشوار" : "أجرة المشوار"); } catch (error) { return refused(error, "لم تتم الخطوة"); }
  }
  const jobs = await driverRideJobs(input.actorId);
  const quote = QUOTE.exec(text);
  const driverStep = quote ? "QUOTE" : DRIVER.find(([, pattern]) => pattern.test(text))?.[0];
  if (driverStep && jobs.length) {
    const job = jobs[0]!;
    const label: Record<string, string> = { ACCEPT: "قبول المشوار", DECLINE: "الاعتذار عن المشوار", QUOTE: "عرض أجرتك", ARRIVED: "وصلت للراكب", START: "بدء المشوار", DONE: "انتهاء المشوار" };
    try { return await review(input, "RIDE_STEP", `ride:${job.id}`, { step: driverStep, summary: `${label[driverStep]}: من ${job.pickup.area} إلى ${job.dropoff.area}${quote ? `، الأجرة ${quote[1]}` : ""}.`, ...(quote ? { amount: quote[1]!.replace(",", ".") } : {}) }, label[driverStep]!); } catch (error) { return refused(error, "لم تتم الخطوة"); }
  }
  if (SHOW.test(text)) {
    if (mine) return notice(`مشوارك: ${mine.label}`, [`من ${mine.pickup.area} إلى ${mine.dropoff.area} مع ${mine.driver?.name ?? "السائق"}.`, ...(mine.fare ? [`الأجرة: ${mine.fare.amount}${mine.fare.state === "PROPOSED" ? "، تنتظر ردك" : ""}.`] : []), ...(mine.driver?.phone ? [`رقمه: ${mine.driver.phone}`] : [])],
      "INFO", mine.fare?.state === "PROPOSED" ? [{ label: "أقبل الأجرة", message: "أقبل الأجرة" }, { label: "أرفض الأجرة", message: "أرفض الأجرة" }] : [{ label: "ألغِ المشوار", message: "ألغِ المشوار" }]);
    if (jobs.length) return notice(`مشاويرك: ${jobs.length}`, jobs.slice(0, 4).map((job) => `${job.label}: من ${job.pickup.area}${job.pickup.details ? ` (${job.pickup.details})` : ""} إلى ${job.dropoff.area}${job.fare ? `، ${job.fare.amount}` : ""}.`),
      "INFO", jobs[0]!.status === "REQUESTED" ? [{ label: "أقبل المشوار", message: "أقبل المشوار" }, { label: "أعتذر", message: "أعتذر عن المشوار" }] : undefined);
    return notice("لا مشوار مفتوح", ["قل مثلًا: «وصلني من خلدا إلى الجبيهة»."]);
  }
  return null;
}

/** «نعم» / «إلغاء» on a ride review. */
export async function decideRideStep(input: Input, decision: "CONFIRM" | "CANCEL"): Promise<Turn | null> {
  const [latest] = await db.select().from(aiResultSets).where(and(eq(aiResultSets.conversationId, input.conversationId))).orderBy(desc(aiResultSets.createdAt)).limit(1);
  const query = latest?.query as { kind?: string; ownerId?: string; action?: string; status?: string } | undefined;
  if (!latest || query?.kind !== "ACTION" || query.ownerId !== input.actorId || (query.action !== "RIDE_REQUEST" && query.action !== "RIDE_STEP")) return null;
  if (query.status !== "PENDING") return notice("تمت معالجة هذه الخطوة من قبل", ["لم يتغير شيء."]);
  const outcome = await confirmPendingAction({ actionId: latest.id, actorId: input.actorId, market: input.market, decision });
  if (outcome.status === "CANCELLED") return notice("لم أرسل شيئًا", ["لم يتغير شيء."]);
  if (outcome.status !== "CONFIRMED") return notice("لم تتم الخطوة", ["message" in outcome ? String(outcome.message) : "راجع المشوار من جديد.", "لم يتغير شيء."], "REFUSED");
  return query.action === "RIDE_REQUEST"
    ? notice("أرسلت طلب المشوار للسائق", ["يقبله أو يعتذر خلال 10 دقائق، ثم يعرض أجرته وتقبلها قبل أن يبدأ."], "INFO", [{ label: "مشواري", message: "مشواري" }])
    : notice("تم", ["المشوار محدّث عند الطرفين."], "INFO", [{ label: "مشواري", message: "مشواري" }]);
}
