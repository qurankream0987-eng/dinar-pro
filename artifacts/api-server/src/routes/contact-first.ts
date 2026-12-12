/**
 * Contact-first release — REST twins of the conversation turns (contact-first-turns.ts).
 * Every route needs a signed-in account; the services decide everything else (consent, publication
 * requirements, own-record checks; strangers get 404). Nothing here buys, pays, assigns or tracks.
 */
import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { marketFor } from "../lib/markets";
import { revealSellerContact, listSaleReports, answerSaleReport } from "../lib/seller-contact";
import { driverCardView, searchAvailableDrivers, setDriverPublicContact, updateDriverPublicCard } from "../lib/driver-directory";
import { and, eq } from "drizzle-orm";
import { db, driverProfiles } from "@workspace/db";

const router: IRouter = Router();

const AnswerBody = z.object({ answer: z.enum(["YES", "NO"]) }).strict();
const DriverContactBody = z.object({
  publish: z.boolean(),
  phone: z.string().trim().min(6).max(32).optional(),
  priceNote: z.string().trim().max(200).nullable().optional(),
}).strict();

router.post("/listings/:id/contact", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  res.json(await revealSellerContact({ listingId: String(req.params.id).slice(0, 120), buyerId: req.actor!.id, market }));
});

router.get("/sale-reports", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  res.json(await listSaleReports({ actorId: req.actor!.id, marketId: market.id, pending: req.query.pending === "true" }));
});

router.post("/sale-reports/:id/answer", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  const body = AnswerBody.parse(req.body);
  res.json(await answerSaleReport({ reportId: String(req.params.id).slice(0, 120), actorId: req.actor!.id, marketId: market.id, answer: body.answer }));
});

router.put("/drivers/me/public-contact", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  const body = DriverContactBody.parse(req.body);
  const row = await setDriverPublicContact({ userId: req.actor!.id, market, publish: body.publish, ...(body.phone ? { phone: body.phone } : {}), ...(body.priceNote !== undefined ? { priceNote: body.priceNote } : {}) });
  res.json({ published: Boolean(row.publicPhone), phone: row.publicPhone, priceNote: row.deliveryPriceNote, consentedAt: row.publicPhoneConsentAt?.toISOString() ?? null });
});

const DriverCardBody = z.object({
  expectedVersion: z.number().int().min(1),
  serviceAreas: z.array(z.string().max(80)).max(8).optional(),
  workingHours: z.string().max(200).nullable().optional(),
  bio: z.string().max(400).nullable().optional(),
}).strict();

router.get("/drivers/me/card", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  const [row] = await db.select().from(driverProfiles).where(and(eq(driverProfiles.userId, req.actor!.id), eq(driverProfiles.marketId, market.id))).limit(1);
  if (!row) { res.status(404).json({ error: "لا يوجد ملف سائق لهذا الحساب في هذا السوق", code: "DRIVER_NOT_FOUND" }); return; }
  res.json(driverCardView(row));
});

router.patch("/drivers/me/card", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  const body = DriverCardBody.parse(req.body);
  res.json(driverCardView(await updateDriverPublicCard({ userId: req.actor!.id, market, ...body })));
});

router.get("/drivers/available", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  const city = typeof req.query.city === "string" ? req.query.city : undefined;
  res.json(await searchAvailableDrivers(market, city ? { city } : {}));
});

export default router;
