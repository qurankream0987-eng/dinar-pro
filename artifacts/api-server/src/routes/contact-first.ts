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
import { searchAvailableDrivers, setDriverPublicContact } from "../lib/driver-directory";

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

router.get("/drivers/available", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  const city = typeof req.query.city === "string" ? req.query.city : undefined;
  res.json(await searchAvailableDrivers(market, city ? { city } : {}));
});

export default router;
