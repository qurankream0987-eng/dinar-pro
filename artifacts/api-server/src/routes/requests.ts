/**
 * Batch 1 REST routes: requests for quotes and the services request board. Every route needs a
 * signed-in account in its active market; the services check ownership (strangers get 404).
 * Nothing here creates an order, a payment or a contact reveal.
 */
import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { marketFor } from "../lib/markets";
import { buyerRfqView, closeRfq, createRfq, declineRfq, listBuyerRfqs, quoteRfq, RFQ_MAX_SUPPLIERS, sellerRfqInbox } from "../lib/rfqs";
import { closeServiceRequest, createServiceRequest, myServiceRequests, respondToServiceRequest, serviceBoard, serviceRequestResponsesFor } from "../lib/service-requests";

const router: IRouter = Router();

const id = (value: unknown) => String(value).slice(0, 120);
const Amount = z.string().trim().min(1).max(32).regex(/^[0-9]+(\.[0-9]+)?$/u);

const RfqBody = z.object({
  title: z.string().trim().min(3).max(120),
  details: z.string().trim().min(1).max(2000),
  quantity: z.number().int().min(1).max(100_000),
  listingIds: z.array(z.string().min(1).max(120)).min(1).max(RFQ_MAX_SUPPLIERS),
}).strict();
const QuoteBody = z.object({
  unitPrice: Amount,
  quantity: z.number().int().min(1).max(100_000).optional(),
  note: z.string().trim().max(500).nullable().optional(),
  validDays: z.number().int().min(1).max(30).optional(),
}).strict();
const ServiceRequestBody = z.object({
  categoryId: z.string().trim().min(1).max(80),
  title: z.string().trim().min(3).max(120),
  details: z.string().trim().min(1).max(2000),
  city: z.string().trim().max(80).nullable().optional(),
  area: z.string().trim().max(80).nullable().optional(),
  budget: Amount.nullable().optional(),
}).strict();
const ResponseBody = z.object({
  message: z.string().trim().min(1).max(1000),
  price: Amount.nullable().optional(),
}).strict();

router.post("/rfqs", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  const body = RfqBody.parse(req.body);
  res.status(201).json(await createRfq({ buyerId: req.actor!.id, market, ...body }));
});
router.get("/rfqs", requireAuth, async (req, res) => {
  res.json(await listBuyerRfqs(req.actor!.id, await marketFor(req)));
});
router.get("/rfqs/inbox", requireAuth, async (req, res) => {
  res.json(await sellerRfqInbox(req.actor!.id, await marketFor(req)));
});
router.get("/rfqs/:id", requireAuth, async (req, res) => {
  res.json(await buyerRfqView(req.actor!.id, id(req.params.id)));
});
router.post("/rfqs/:id/quote", requireAuth, async (req, res) => {
  const body = QuoteBody.parse(req.body);
  res.json(await quoteRfq({ rfqId: id(req.params.id), sellerId: req.actor!.id, ...body }));
});
router.post("/rfqs/:id/decline", requireAuth, async (req, res) => {
  res.json(await declineRfq({ rfqId: id(req.params.id), sellerId: req.actor!.id }));
});
router.post("/rfqs/:id/close", requireAuth, async (req, res) => {
  res.json(await closeRfq(req.actor!.id, id(req.params.id)));
});

router.post("/service-requests", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  const body = ServiceRequestBody.parse(req.body);
  res.status(201).json(await createServiceRequest({ requesterId: req.actor!.id, market, ...body }));
});
router.get("/service-requests", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  const categoryId = typeof req.query.categoryId === "string" ? req.query.categoryId.slice(0, 80) : undefined;
  res.json(await serviceBoard({ viewerId: req.actor!.id, market, categoryId }));
});
router.get("/service-requests/mine", requireAuth, async (req, res) => {
  res.json(await myServiceRequests(req.actor!.id, await marketFor(req)));
});
router.get("/service-requests/:id/responses", requireAuth, async (req, res) => {
  res.json(await serviceRequestResponsesFor({ requestId: id(req.params.id), requesterId: req.actor!.id }));
});
router.post("/service-requests/:id/responses", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  const body = ResponseBody.parse(req.body);
  res.status(201).json(await respondToServiceRequest({ requestId: id(req.params.id), providerId: req.actor!.id, market, ...body }));
});
router.post("/service-requests/:id/close", requireAuth, async (req, res) => {
  res.json(await closeServiceRequest(req.actor!.id, id(req.params.id)));
});

export default router;
