import { Router } from "express";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, driverProfiles, users } from "@workspace/db";
import { requireAuth } from "../lib/auth";
import { DRIVER_STATUS_LABELS, driverPolicy, reviewDriverProfile, revokeCourierAssignment, VEHICLE_LABELS, type VehicleType } from "../lib/driver";
import { marketFor } from "../lib/markets";

/**
 * Block F4: the only path to an APPROVED driver. The conversation can draft and submit a
 * profile but never approve it; a market administrator reviews it here.
 */
const router = Router();

const ReviewBody = z.object({ decision: z.enum(["APPROVE", "SUSPEND"]) }).strict();

/** The market's registrations, those waiting for a decision first. */
router.get("/admin/drivers", requireAuth, async (req, res): Promise<void> => {
  if (req.actor!.role !== "ADMIN" || req.actor!.status !== "ACTIVE") return void res.status(403).json({ error: "هذا الإجراء لإدارة السوق فقط" });
  const rows = await db.select({ profile: driverProfiles, name: users.displayName, phone: users.normalizedPhone, phoneVerified: users.phoneVerified })
    .from(driverProfiles).innerJoin(users, eq(users.id, driverProfiles.userId))
    .where(and(eq(driverProfiles.marketId, (await marketFor(req)).id), ne(driverProfiles.status, "DRAFT")))
    .orderBy(sql`${driverProfiles.status} = 'PENDING_VERIFICATION' DESC`, desc(driverProfiles.updatedAt)).limit(100);
  res.json(rows.map(({ profile, ...owner }) => ({
    id: profile.id, ...owner, canApprove: owner.phoneVerified || !driverPolicy({ id: profile.marketId }).requiresVerifiedPhone, company: profile.companyName, licence: profile.companyLicence, vehicle: profile.vehicleType ? VEHICLE_LABELS[profile.vehicleType as VehicleType] ?? null : null,
    serviceCity: profile.serviceCity, status: profile.status, statusLabel: DRIVER_STATUS_LABELS[profile.status],
  })));
});

router.post("/admin/drivers/:id/review", requireAuth, async (req, res) => {
  const parsed = ReviewBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "بيانات المراجعة غير صالحة" });
    return;
  }
  const profile = await reviewDriverProfile({ adminId: req.actor!.id, profileId: String(req.params.id), decision: parsed.data.decision });
  res.json({ id: profile.id, status: profile.status, statusLabel: DRIVER_STATUS_LABELS[profile.status], availability: profile.availability });
});

const RevokeAssignmentBody = z.object({
  reason: z.string().trim().min(8).max(500),
  idempotencyKey: z.string().min(12).max(128),
}).strict();

router.post("/admin/orders/:id/courier-assignment/revoke", requireAuth, async (req, res) => {
  const parsed = RevokeAssignmentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "سبب إلغاء الإسناد مطلوب" });
    return;
  }
  const result = await revokeCourierAssignment({
    adminId: req.actor!.id,
    orderId: String(req.params.id),
    market: await marketFor(req),
    reason: parsed.data.reason,
    idempotencyKey: parsed.data.idempotencyKey,
  });
  res.json(result);
});

export default router;
