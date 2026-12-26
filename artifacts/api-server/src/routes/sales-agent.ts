/** «جاسم روح بِع لي»: the seller's card (lib/sales-agent-desk.ts). Every route needs an account and the switch. */
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { majorToMinor } from "../lib/commercial-policy";
import { marketFor } from "../lib/markets";
import { assertSalesAgent, salesDesk, saveSalesRules } from "../lib/sales-agent-desk";

const router = Router();
const open: RequestHandler = (_req, res, next) => {
  assertSalesAgent();
  res.set("Cache-Control", "private, no-store");
  next();
};
const Rules = z.object({
  active: z.boolean(),
  acceptOrders: z.boolean(),
  lowestPrice: z.string().regex(/^\d{1,9}(?:\.\d{1,3})?$/).nullable(),
  bulkQuantity: z.number().int().min(2).max(1000).nullable(),
  bulkPercent: z.number().min(1).max(90).nullable(),
  deliveryNote: z.string().trim().max(300),
  notes: z.string().trim().max(1000),
}).strict();

router.get("/sales-agent", open, requireAuth, async (req, res) => {
  res.json(await salesDesk(req.actor!.id, await marketFor(req)));
});

router.put("/sales-agent/listings/:id", open, requireAuth, async (req, res) => {
  const { lowestPrice, ...values } = Rules.parse(req.body);
  const market = await marketFor(req);
  const lowestPriceMinor = lowestPrice === null ? null : majorToMinor(Number(lowestPrice), market.minorUnitScale)!;
  res.json({ rules: await saveSalesRules({ sellerId: req.actor!.id, listingId: String(req.params.id).slice(0, 80), market, values: { ...values, lowestPriceMinor } }) });
});

export default router;
