/**
 * «ما ينتظرني» (DINAR_AUTO_REVIEW): the administrator's one card of what only a person decides —
 * reports, disputes and refunds, and passenger transport. Read by code, no model. Anyone else's words
 * go on as usual. Each button is a phrase the server resolves again: role, state and target.
 */
import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { adCreativeReviews, businessProfiles, connectPartners, db, disputes, driverProfiles, marketplaceReports, moderationReasonCodes, offers, orders, partnerRegistryEntries, users, whopDisputes } from "@workspace/db";
import { ComposedSurfaceSchema } from "@workspace/api-zod/surface-composition";
import { autoReviewOn, decideListingReport } from "../lib/auto-review";
import { notifyUserAfterDecision } from "../lib/notifications";
import { normalizeSearch } from "./search-context";
import type { ToolResult } from "./tool-registry";

const ASK = /^(?:جاسم\s+)?(?:(?:اعرض|وريني|افتح|هات|شوف)\s+(?:لي\s+)?)?(?:(?:ما|ماذا|شو|ايش|وش|شنو|مين|اللي)\s+(?:الذي\s+|اللي\s+|في\s+)?(?:ينتظرني|بينتظرني|مستنيني|ينتظر\s+(?:قراري|موافقتي|مني))|(?:ما\s+)?ينتظرني|(?:الامور|الاشياء|الطلبات)\s+(?:التي\s+|اللي\s+)?(?:تنتظرني|بانتظاري|تنتظر\s+(?:قراري|موافقتي)))$/u;
const DECIDE = /^(اعد|ابق)\s+(?:الاعلان\s+)?(?:معروضا|مسحوبا)\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/u;

export type WaitingIntent = { kind: "LIST" } | { kind: "DECIDE"; outcome: "RESTORE" | "KEEP"; reportId: string };
export function waitingIntentOf(message: string): WaitingIntent | undefined {
  if (message.length > 120) return undefined;
  const text = message.replace(/[أإآ]/gu, "ا").replace(/[\u064b-\u0652]/gu, "").replace(/[؟?!.،]+$/u, "").trim();
  const decided = DECIDE.exec(text);
  if (decided) return { kind: "DECIDE", outcome: decided[1] === "اعد" ? "RESTORE" : "KEEP", reportId: decided[2]! };
  return ASK.test(normalizeSearch(text)) ? { kind: "LIST" } : undefined;
}

const TARGET_LABEL: Record<string, string> = { USER: "حساب", ORDER: "طلب", MESSAGE: "رسالة", AI_ANSWER: "إجابة من جاسم" };
const since = (at: Date) => {
  const hours = Math.floor((Date.now() - at.getTime()) / 3_600_000);
  return hours < 1 ? "منذ أقل من ساعة" : hours < 48 ? `منذ ${hours} ساعة` : `منذ ${Math.floor(hours / 24)} يومًا`;
};
const line = (value: unknown, fallback: string) => (String(value ?? "").replace(/\s+/gu, " ").trim() || fallback).slice(0, 110);

async function waiting(marketId: string) {
  const open = eq(marketplaceReports.status, "OPEN");
  const settledCase = sql`${whopDisputes.status} !~* '(won|lost|closed|resolved|accepted|denied|withdrawn)'`;
  const n = async (query: Promise<{ n: number }[]>) => (await query)[0]?.n ?? 0;
  const [reports, reportCount, disputeRows, disputeCount, paymentCases, rides, rideCount, ...left] = await Promise.all([
    db.select({ id: marketplaceReports.id, targetType: marketplaceReports.targetType, targetId: marketplaceReports.targetId, createdAt: marketplaceReports.createdAt, reason: moderationReasonCodes.labelAr })
      .from(marketplaceReports).leftJoin(moderationReasonCodes, eq(moderationReasonCodes.code, marketplaceReports.reasonCode)).where(open).orderBy(asc(marketplaceReports.createdAt)).limit(50),
    n(db.select({ n: count() }).from(marketplaceReports).where(open)),
    db.select({ reason: disputes.reason, createdAt: disputes.createdAt, title: orders.data }).from(disputes).innerJoin(orders, eq(orders.id, disputes.orderId)).where(eq(disputes.status, "OPEN")).orderBy(desc(disputes.createdAt)).limit(3),
    n(db.select({ n: count() }).from(disputes).where(eq(disputes.status, "OPEN"))),
    n(db.select({ n: count() }).from(whopDisputes).where(settledCase)),
    db.select({ id: partnerRegistryEntries.id, licence: partnerRegistryEntries.rideLicenceRef, insurance: partnerRegistryEntries.rideInsuranceRef })
      .from(partnerRegistryEntries).where(and(eq(partnerRegistryEntries.marketId, marketId), eq(partnerRegistryEntries.rideStatus, "PENDING"))).limit(1),
    n(db.select({ n: count() }).from(partnerRegistryEntries).where(and(eq(partnerRegistryEntries.marketId, marketId), eq(partnerRegistryEntries.rideStatus, "PENDING")))),
    // What the code would not decide stays where it was; it is counted here so that nothing is forgotten.
    n(db.select({ n: count() }).from(adCreativeReviews).where(inArray(adCreativeReviews.state, ["SUBMITTED", "IN_REVIEW"]))),
    n(db.select({ n: count() }).from(businessProfiles).where(eq(businessProfiles.verificationStatus, "PENDING_REVIEW"))),
    n(db.select({ n: count() }).from(driverProfiles).where(eq(driverProfiles.status, "PENDING_VERIFICATION"))),
    n(db.select({ n: count() }).from(connectPartners).where(eq(connectPartners.status, "PENDING_REVIEW"))),
  ]);
  // Several people may report one listing: it is one decision.
  const seen = new Set<string>();
  const first = reports.filter((row) => !seen.has(`${row.targetType}:${row.targetId}`) && seen.add(`${row.targetType}:${row.targetId}`)).slice(0, 2);
  const ids = first.filter((row) => row.targetType === "LISTING").map((row) => row.targetId);
  const listings = new Map((ids.length ? await db.select({ id: offers.id, status: offers.status, data: offers.data }).from(offers).where(inArray(offers.id, ids)) : []).map((row) => [row.id, row]));
  return { first, reportCount, listings, disputeRows, disputeCount, paymentCases, ride: rides[0], rideCount, left: left as number[] };
}

export function waitingSurface(data: Awaited<ReturnType<typeof waiting>>) {
  const total = data.reportCount + data.disputeCount + data.paymentCases + data.rideCount;
  const [ads, businesses, drivers, partners] = data.left as [number, number, number, number];
  const leftovers = [ads && `إعلانات ممولة ${ads}`, businesses && `أنشطة تجارية ${businesses}`, drivers && `سائقو طرود ${drivers}`, partners && `شركاء كونيكت ${partners}`].filter(Boolean);
  const sections: unknown[] = [
    { type: "header", title: "ما ينتظرني", subtitle: total ? `${total} بانتظار قرارك` : "لا شيء ينتظر قرارك الآن", badge: { label: total ? "قرارك" : "مكتمل", tone: total ? "WARNING" : "SUCCESS" } },
    { type: "facts", rows: [
      { label: "بلاغات", value: String(data.reportCount) },
      { label: "نزاعات الطلبات", value: String(data.disputeCount) },
      { label: "اعتراضات دفع واسترداد", value: String(data.paymentCases) },
      { label: "نقل ركاب", value: String(data.rideCount) },
    ] },
  ];
  for (const report of data.first) {
    const listing = data.listings.get(report.targetId);
    sections.push({ type: "text", text: `بلاغ: ${listing ? `«${line(listing.data.title, "إعلان")}»` : (TARGET_LABEL[report.targetType] ?? "إعلان")} — ${line(report.reason, "سبب آخر")}، ${since(report.createdAt)}.${listing ? (listing.status === "PUBLISHED" ? " الإعلان معروض الآن." : " الإعلان مسحوب حتى تقرر.") : ""}` });
    if (listing) sections.push({ type: "actions", items: [
      { kind: "SEND", label: listing.status === "PUBLISHED" ? "أبقه معروضًا" : "أعده للسوق", message: `أعد الإعلان معروضا ${report.id}`, emphasis: "SECONDARY" },
      { kind: "SEND", label: listing.status === "PUBLISHED" ? "اسحبه" : "أبقه مسحوبًا", message: `أبق الإعلان مسحوبا ${report.id}`, emphasis: "DANGER" },
    ] });
  }
  for (const row of data.disputeRows) sections.push({ type: "text", text: `نزاع: «${line((row.title as { title?: unknown } | null)?.title, "طلب")}» — ${line(row.reason, "سبب آخر")}، ${since(row.createdAt)}.` });
  if (data.ride) {
    sections.push({ type: "text", text: `نقل ركاب: ترخيص ${line(data.ride.licence, "—")} وتأمين ${line(data.ride.insurance, "—")}. تحقّق منهما لدى الجهة المختصة قبل الاعتماد.` });
    sections.push({ type: "actions", items: [
      { kind: "SEND", label: "اعتمد نقل الركاب", message: `اعتمد نقل الركاب ${data.ride.id}`, emphasis: "PRIMARY" },
      { kind: "SEND", label: "ارفض", message: `ارفض نقل الركاب ${data.ride.id}`, emphasis: "DANGER" },
    ] });
  }
  if (leftovers.length) sections.push({ type: "notice", tone: "INFO", text: `لم يحسمها الفحص الآلي وبقيت في صفحات الإدارة: ${leftovers.join("، ")}.` });
  const pages = [
    data.reportCount && { kind: "NAVIGATE", label: "كل البلاغات", path: "/admin/trust-safety" },
    data.disputeCount && { kind: "NAVIGATE", label: "النزاعات", path: "/admin/disputes" },
    data.paymentCases && { kind: "NAVIGATE", label: "الاسترداد", path: "/admin/refunds" },
  ].filter(Boolean);
  if (pages.length) sections.push({ type: "actions", items: pages });
  return ComposedSurfaceSchema.parse({ version: 1, label: "ما ينتظرني", size: "MEDIUM", state: "READY", testId: "admin-waiting", sections });
}

export async function executeWaitingTurn(input: { actorId?: string; marketId: string; message: string }) {
  if (!autoReviewOn() || !input.actorId) return null;
  const intent = waitingIntentOf(input.message);
  if (!intent) return null;
  const [reader] = await db.select({ role: users.role, status: users.status }).from(users).where(eq(users.id, input.actorId));
  if (reader?.role !== "ADMIN" || reader.status !== "ACTIVE") return null;
  let said = "";
  if (intent.kind === "DECIDE") {
    const decided = await decideListingReport(input.actorId, intent.reportId, intent.outcome);
    said = decided
      ? intent.outcome === "RESTORE" ? `«${line(decided.title, "الإعلان")}» معروض، وأُغلق البلاغ. ` : `«${line(decided.title, "الإعلان")}» مسحوب، وأُغلق البلاغ. `
      : "هذا البلاغ أُغلق من قبل أو غير موجود؛ لم يتغير شيء. ";
    for (const report of decided?.reports ?? []) notifyUserAfterDecision({ recipientId: report.reporterId, templateKey: "REPORT_RESOLVED", data: { reportId: report.id, status: report.status } });
  }
  const surface = waitingSurface(await waiting(input.marketId));
  return {
    tool: "adminWaiting",
    version: 1 as const,
    result: {
      kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), listings: [], query: { kind: "CONVERSATION", ownerId: input.actorId },
      prompt: `${said}هذا ما ينتظر قرارك. الباقي يعتمده الفحص الآلي وحده.`,
      advice: { kind: "GROUNDED_ADVICE", scope: "CONVERSATION", authority: "SERVER" },
      displaySurface: surface,
    } as unknown as ToolResult,
  };
}
