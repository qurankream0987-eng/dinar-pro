/**
 * Approval by code instead of by a person (owner decision 2027-01-02, DINAR_AUTO_REVIEW=on).
 *
 * What a person used to approve one by one (paid ads, business profiles, Connect partners, parcel
 * drivers) is decided by the same checks the reviewer's own endpoint applies, plus the word filter.
 * A check that fails never rejects: the item stays in its old queue. A report withdraws the listing
 * at once. People decide only reports, disputes and refunds, and passenger transport.
 *
 * Nothing here claims that a person checked anything: a business approved this way is «نشاط مسجّل»,
 * never «موثّق».
 */
import { and, asc, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { businessVerificationEvents, db, marketplaceReports, moderationAudit, offers, users } from "@workspace/db";
import { judgeCloudLine } from "./ads/bird-cloud-check";
import { logger } from "./logger";
import { moderateListing, recordModerationAudit } from "./moderation";
import { notifyAdminEvent } from "./notify-n5";
import { activePolicyRules, matchingPolicyRule } from "./publication-policy";

export const autoReviewOn = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_AUTO_REVIEW === "on";

/** The word filter: insults, prohibited items and the market's own policy terms. A doubtful word is not clean. */
export async function wordsAreClean(marketId: string, text: string, tx: any = db): Promise<boolean> {
  if (judgeCloudLine(text) !== "FINE") return false;
  return !matchingPolicyRule(await activePolicyRules(marketId, tx), { text });
}

/** The administrator on whose authority the code decides where a record must name one; never the applicant. */
export async function standingAdmin(tx: any, notUserId: string): Promise<string | undefined> {
  const rows: { id: string }[] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "ADMIN"), eq(users.status, "ACTIVE"), notInArray(users.id, [notUserId])))
    .orderBy(asc(users.createdAt))
    .limit(20);
  const owners = (process.env.OWNER_IDS ?? "").split(",").map((value) => value.trim());
  return (rows.find((row) => owners.includes(row.id)) ?? rows[0])?.id;
}

/** Of these verified businesses, the ones code approved: shown as registered, never as verified. */
export async function approvedByCode(businessIds: readonly string[]): Promise<Set<string>> {
  if (!businessIds.length) return new Set();
  const rows = await db
    .select({ businessId: businessVerificationEvents.businessId, actorKind: businessVerificationEvents.actorKind })
    .from(businessVerificationEvents)
    .where(and(inArray(businessVerificationEvents.businessId, [...businessIds]), eq(businessVerificationEvents.action, "VERIFIED")))
    .orderBy(asc(businessVerificationEvents.createdAt));
  const last = new Map(rows.map((row) => [row.businessId, row.actorKind]));
  return new Set([...last].filter(([, kind]) => kind === "SYSTEM").map(([id]) => id));
}

// ─── Reports ────────────────────────────────────────────────────────────────

const WITHDRAWN_REASON = "سُحب آليًا عند وصول بلاغ، بانتظار قرار الإدارة";

async function lastListingAction(tx: any, listingId: string) {
  const [row] = await tx
    .select({ action: moderationAudit.action, actorRole: moderationAudit.actorRole })
    .from(moderationAudit)
    .where(and(eq(moderationAudit.targetType, "LISTING"), eq(moderationAudit.targetId, listingId)))
    .orderBy(desc(moderationAudit.createdAt), desc(moderationAudit.id))
    .limit(1);
  return row as { action: string; actorRole: string } | undefined;
}
async function withdrawnByReport(tx: any, listingId: string) {
  const last = await lastListingAction(tx, listingId);
  return last?.action === "LISTING_HIDE" && last.actorRole === "SYSTEM";
}

/**
 * A reported listing leaves the market until the admin decides. Once the admin has dismissed a report
 * on a listing, later reports only queue: a rival cannot take the same listing down again and again.
 */
export async function withdrawReportedListing(tx: any, report: { id: string; reporterId: string; targetType: string; targetId: string }): Promise<boolean> {
  if (!autoReviewOn() || report.targetType !== "LISTING") return false;
  const [cleared] = await tx
    .select({ id: marketplaceReports.id })
    .from(marketplaceReports)
    .where(and(eq(marketplaceReports.targetType, "LISTING"), eq(marketplaceReports.targetId, report.targetId), eq(marketplaceReports.status, "DISMISSED")))
    .limit(1);
  if (cleared) return false;
  const [listing] = await tx.select({ status: offers.status }).from(offers).where(eq(offers.id, report.targetId)).for("update");
  if (listing?.status !== "PUBLISHED") return false;
  await moderateListing(tx, { actor: { id: report.reporterId, role: "SYSTEM" }, listingId: report.targetId, action: "HIDE", reason: WITHDRAWN_REASON, reportId: report.id });
  return true;
}

/**
 * Called inside an admin's decision on a listing report. Keeping the listing down records the admin as
 * the one who decided; a dismissal brings it back once no other report on it is open.
 * Returns true when the listing needs no further action.
 */
export async function settleWithdrawal(
  tx: any,
  input: { actor: { id: string; role: string }; report: { id: string; targetType: string; targetId: string }; outcome: "RESTORE" | "KEEP"; reason: string },
): Promise<boolean> {
  if (input.report.targetType !== "LISTING" || !(await withdrawnByReport(tx, input.report.targetId))) return false;
  if (input.outcome === "KEEP") {
    await recordModerationAudit(tx, { actor: input.actor, action: "LISTING_HIDE", targetType: "LISTING", targetId: input.report.targetId, reportId: input.report.id, reason: input.reason });
    return true;
  }
  const [other] = await tx
    .select({ id: marketplaceReports.id })
    .from(marketplaceReports)
    .where(and(eq(marketplaceReports.targetType, "LISTING"), eq(marketplaceReports.targetId, input.report.targetId), eq(marketplaceReports.status, "OPEN"), sql`${marketplaceReports.id} <> ${input.report.id}`))
    .limit(1);
  if (!other) await moderateListing(tx, { actor: input.actor, listingId: input.report.targetId, action: "RESTORE", reason: input.reason, reportId: input.report.id });
  return true;
}

/** Tells the owner that something needs their decision. Never throws and never delays the caller. */
export function tellOwnerSomethingWaits(): void {
  if (!autoReviewOn()) return;
  void notifyAdminEvent("admin.waiting").catch((error) => logger.warn({ event: "dinar_waiting_notice_failed", code: (error as { code?: string }).code ?? "ERROR" }, "waiting notice failed"));
}

/** The admin's answer in the chat to a reported listing: it settles every open report on that listing. */
export async function decideListingReport(adminId: string, reportId: string, outcome: "RESTORE" | "KEEP"): Promise<{ title: string; reports: { id: string; reporterId: string; status: string }[] } | null> {
  return db.transaction(async (tx) => {
    const [admin] = await tx.select({ id: users.id, role: users.role, status: users.status }).from(users).where(eq(users.id, adminId));
    if (admin?.role !== "ADMIN" || admin.status !== "ACTIVE") return null;
    const [report] = await tx.select().from(marketplaceReports).where(eq(marketplaceReports.id, reportId));
    if (report?.targetType !== "LISTING") return null;
    const [listing] = await tx.select({ status: offers.status, data: offers.data }).from(offers).where(eq(offers.id, report.targetId)).for("update");
    if (!listing) return null;
    const now = new Date();
    const actor = { id: admin.id, role: admin.role };
    const reason = outcome === "RESTORE" ? "راجعت الإدارة البلاغ وأبقت الإعلان معروضًا" : "راجعت الإدارة البلاغ وأبقت الإعلان مسحوبًا";
    const status = outcome === "RESTORE" ? "DISMISSED" : "ACTIONED";
    const settled = await tx
      .update(marketplaceReports)
      .set({ status, resolvedBy: admin.id, resolvedAt: now, resolutionNote: reason, updatedAt: now })
      .where(and(eq(marketplaceReports.targetType, "LISTING"), eq(marketplaceReports.targetId, report.targetId), eq(marketplaceReports.status, "OPEN")))
      .returning({ id: marketplaceReports.id, reporterId: marketplaceReports.reporterId, status: marketplaceReports.status });
    if (!settled.length) return null;
    for (const row of settled)
      await recordModerationAudit(tx, { actor, action: `REPORT_${status}`, targetType: "REPORT", targetId: row.id, reportId: row.id, reason, before: { status: "OPEN" }, after: { status, action: outcome } });
    if (!(await settleWithdrawal(tx, { actor, report, outcome, reason })) && outcome === "KEEP" && listing.status === "PUBLISHED")
      await moderateListing(tx, { actor, listingId: report.targetId, action: "HIDE", reason, reportId: report.id });
    return { title: String(listing.data.title ?? "إعلان"), reports: settled };
  });
}
