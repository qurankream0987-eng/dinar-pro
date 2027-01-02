/** The one-card direct order (lib/direct-orders.ts). Every route needs an account and the switch. */
import { openDirectOrder } from "../lib/open-direct-order";
import { offersAwaiting } from "../lib/offer-notices";
import { combinedOrderOn, supplyOrderView } from "../lib/supply-order";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { eq } from "drizzle-orm";
import { db, users } from "@workspace/db";
import { logger } from "../lib/logger";
import { forgetOrderDetails, saveOrderDetails, setAutoAccept } from "../lib/order-preferences";
import { marketFor } from "../lib/markets";
import { DIRECT_STEPS, afterAcceptance, afterStandingAcceptance, arrangeDelivery, assertDirectOrders, buyerPhoneOf, cliqAliasOf, directKey, directOrderCard, directOrderForm, directOrderStep, needsAddress, orderOfCard, orderableListing, ordersAwaitingSeller, sellerCliq, shareCliq, standingAcceptance } from "../lib/direct-orders";
import { DECLINE_REASONS, DRIVER_ACTIONS, PROBLEM_KINDS, answerFare, answerJob, answerProblem, cancelCarrier, deliverOwn, carrierOptions, carrierQuote, driverJobs, requestCarrier } from "../lib/order-delivery";
import { placeDirectOrder, runOrderAction } from "./marketplace";

const router = Router();
const open: RequestHandler = (_req, res, next) => {
  assertDirectOrders();
  res.set("Cache-Control", "private, no-store");
  next();
};
const Ref = z.string().regex(/^[A-Za-z0-9-]{8,80}$/);
const FormQuery = z.object({ listingId: z.string().min(1).max(120), ref: Ref, another: z.literal("1").optional() }).strict();
const text = (max: number) => z.string().trim().max(max);
const PlaceBody = z
  .object({
    listingId: z.string().min(1).max(120),
    ref: Ref,
    quantity: z.number().int().min(1).max(1000),
    selection: z.array(z.string().max(80)).max(60).optional(),
    method: z.enum(["CASH_IN_PERSON", "CLIQ"]),
    phone: text(32).min(6),
    address: z.object({ city: text(100).min(2), area: text(100).min(2), details: text(300).min(3) }).strict().optional(),
    when: text(120).optional(),
    // «احفظ بياناتي للطلب القادم»: the buyer's own choice; false forgets what was saved.
    remember: z.boolean().optional(),
    expectedSubtotalMinor: z.number().int().min(0),
    // Without it, a product whose order is still open returns that order.
    another: z.literal(true).optional(),
  })
  .strict();
const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });

router.get("/direct-orders/form", open, requireAuth, async (req, res) => {
  const query = FormQuery.parse(req.query);
  try {
    res.json(await directOrderForm({ actorId: req.actor!.id, market: await marketFor(req), ...query }));
  } catch (error) {
    // An older card opened after the item was sold: an ordinary answer for the card, not a failed request.
    if ((error as { code?: string }).code !== "NOT_ORDERABLE") throw error;
    res.json({ kind: "UNAVAILABLE", message: (error as Error).message });
  }
});

/** Price offers this person must answer, for the line above the conversation. */
router.get("/negotiations/awaiting", requireAuth, async (req, res) => {
  const waiting = await offersAwaiting(req.actor!.id, await marketFor(req));
  const [latest] = waiting;
  const amount = latest && (latest.role === "SELLER" ? latest.offerAmount : latest.counterAmount);
  res.json({ count: waiting.length, latest: latest ? { title: latest.title, role: latest.role, amount: amount ? `${amount} ${latest.currency}` : null } : null });
});

router.get("/direct-orders/awaiting", open, requireAuth, async (req, res) => {
  res.json(await ordersAwaitingSeller(req.actor!.id, (await marketFor(req)).id));
});

/** A failure here leaves the order waiting for the seller, exactly as without automatic acceptance. */
async function acceptWithoutAsking(orderId: string, market: Awaited<ReturnType<typeof marketFor>>) {
  const standing = await standingAcceptance(orderId);
  if (!standing) return;
  try {
    const [seller] = await db.select().from(users).where(eq(users.id, standing.sellerId));
    const result = await runOrderAction({ actor: seller, params: { id: orderId, action: "accept" }, body: {} });
    if (!result.expired) await afterStandingAcceptance({ orderId, market, ...standing });
  } catch (error) {
    logger.warn({ err: error, orderId }, "automatic order acceptance failed");
  }
}

router.put("/direct-orders/auto-accept", open, requireAuth, async (req, res) => {
  const { on } = z.object({ on: z.boolean() }).strict().parse(req.body);
  await setAutoAccept(req.actor!.id, on);
  res.json({ on });
});

/** A shop's list across suppliers (DINAR_COMBINED_ORDER); each line is then sent as its own direct order. */
router.get("/supply-orders/:id", open, requireAuth, async (req, res) => {
  if (!combinedOrderOn()) throw fail(404, "غير متاح", "COMBINED_ORDER_OFF");
  res.json(await supplyOrderView({ actorId: req.actor!.id, planId: z.string().uuid().parse(req.params.id), market: await marketFor(req) }));
});

router.post("/direct-orders", open, requireAuth, async (req, res) => {
  const body = PlaceBody.parse(req.body);
  const actorId = req.actor!.id;
  const market = await marketFor(req);
  let orderId = (await orderOfCard(actorId, body.ref)) ?? (body.another ? null : (await openDirectOrder(actorId, body.listingId))?.id ?? null);
  if (!orderId) {
    const listing = await orderableListing(body.listingId, market, actorId);
    if (!listing) throw fail(409, "لا يمكن طلب هذا المنتج الآن. تواصل مع البائع من بطاقة المنتج.", "NOT_ORDERABLE");
    if (listing.offer.sellerId === actorId) throw fail(409, "هذا عرضك؛ لا يمكنك طلبه من نفسك.", "OWN_LISTING");
    if (!listing.payments.includes(body.method)) throw fail(409, "البائع لا يقبل طريقة الدفع هذه.", "PAYMENT_NOT_ACCEPTED");
    if (needsAddress(listing.fulfilment) && !body.address) throw fail(400, "اكتب العنوان.", "ADDRESS_REQUIRED");
    orderId = await placeDirectOrder({
      actorId,
      line: { listingId: body.listingId, quantity: body.quantity, fulfilmentType: listing.fulfilment, ...(body.selection?.length ? { selection: body.selection } : {}) },
      idempotencyKey: directKey(body.ref),
      expected: { subtotalMinor: body.expectedSubtotalMinor, currency: market.currencyCode },
      terms: {
        method: body.method,
        buyerPhone: buyerPhoneOf(body.phone, market),
        consentAt: new Date().toISOString(),
        ...(body.another ? { another: true } : {}),
        arrange: arrangeDelivery({ actorId, market, fulfilment: listing.fulfilment, ...(body.address ? { address: body.address } : {}), ...(body.when ? { when: body.when } : {}) }),
      },
    });
  }
  if (body.remember === true) await saveOrderDetails(actorId, { phone: buyerPhoneOf(body.phone, market), method: body.method, ...(body.address ?? {}) });
  if (body.remember === false) await forgetOrderDetails(actorId);
  await acceptWithoutAsking(orderId, market);
  res.status(201).json(await directOrderCard({ actorId, orderId, market }));
});

const target = async (req: Parameters<RequestHandler>[0]) => ({ actorId: req.actor!.id, orderId: String(req.params.id).slice(0, 80), market: await marketFor(req) });

router.get("/direct-orders/:id", open, requireAuth, async (req, res) => {
  res.json(await directOrderCard(await target(req)));
});

router.post("/direct-orders/:id/accept", open, requireAuth, async (req, res) => {
  const { cliq } = z.object({ cliq: text(40).optional() }).strict().parse(req.body ?? {});
  const order = await target(req);
  const card = await directOrderCard(order);
  if (card.role !== "SELLER") throw fail(403, "قبول الطلب للبائع.", "ROLE_FORBIDDEN");
  const alias = card.payment.method === "CLIQ" ? cliqAliasOf(cliq) : undefined;
  if (card.status === "CREATED") {
    const result = await runOrderAction({ actor: req.actor, params: { id: order.orderId, action: "accept" }, body: {} });
    if (result.expired) throw fail(409, "انتهت مهلة قبول الطلب وأُعيد المخزون.", "ORDER_EXPIRED");
  }
  await afterAcceptance({ ...order, ...(alias ? { alias } : {}) });
  res.json(await directOrderCard(order));
});

router.get("/direct-orders/:id/cliq", open, requireAuth, async (req, res) => {
  res.json(await sellerCliq(await target(req)));
});

router.post("/direct-orders/:id/cliq", open, requireAuth, async (req, res) => {
  const { cliq } = z.object({ cliq: text(40) }).strict().parse(req.body);
  const order = await target(req);
  await shareCliq({ ...order, alias: cliq });
  res.json(await directOrderCard(order));
});

// ─── Delivery inside the order (lib/order-delivery) ─────────────────────────
const AddressBody = z.object({ city: text(100).min(2), area: text(100).min(2), details: text(300).min(3) }).strict();

const Answers = z.record(z.string().max(120), text(200)).refine((answers) => Object.keys(answers).length <= 6);

router.post("/direct-orders/:id/carriers/quote", open, requireAuth, async (req, res) => {
  const body = z.object({ option: z.string().regex(/^c:[A-Za-z0-9-]{8,80}$/), answers: Answers, city: text(100).optional(), area: text(100).optional() }).strict().parse(req.body);
  res.json(await carrierQuote({ ...(await target(req)), ...body }));
});

router.get("/direct-orders/:id/carriers", open, requireAuth, async (req, res) => {
  const { city, area } = z.object({ city: text(100).optional(), area: text(100).optional() }).strict().parse(req.query);
  res.json(await carrierOptions({ ...(await target(req)), ...(city && area ? { city, area } : {}) }));
});

router.post("/direct-orders/:id/carrier", open, requireAuth, async (req, res) => {
  const body = z.object({ option: z.string().regex(/^[cd]:[A-Za-z0-9-]{8,80}$/), address: AddressBody.optional(), answers: Answers.optional() }).strict().parse(req.body);
  const order = await target(req);
  await requestCarrier({ ...order, ...body });
  res.status(201).json(await directOrderCard(order));
});

router.post("/direct-orders/:id/carrier/cancel", open, requireAuth, async (req, res) => {
  z.object({}).strict().parse(req.body ?? {});
  const order = await target(req);
  await cancelCarrier(order);
  res.json(await directOrderCard(order));
});

/** The asker's one-tap answer to the driver's price for this order (DINAR_DELIVERY_FARE). */
router.post("/direct-orders/:id/carrier/fare", open, requireAuth, async (req, res) => {
  const body = z.object({ accept: z.boolean(), fare: z.number().int().positive().max(100_000_000).optional() }).strict().parse(req.body);
  const order = await target(req);
  await answerFare({ ...order, ...body });
  res.json(await directOrderCard(order));
});

/** The seller's word when the driver cannot hand it over (DINAR_DELIVERY_PROBLEMS): try again, or bring it back. */
router.post("/direct-orders/:id/carrier/problem", open, requireAuth, async (req, res) => {
  const body = z.object({ decision: z.enum(["RETRY", "RETURN", "REASSIGN"]) }).strict().parse(req.body);
  const order = await target(req);
  await answerProblem({ ...order, ...body });
  res.json(await directOrderCard(order));
});

/** The store carries its own order (DINAR_DELIVERY_OWN): start it, then say it left. The buyer's code ends it. */
router.post("/direct-orders/:id/carrier/own", open, requireAuth, async (req, res) => {
  const body = z.object({ step: z.enum(["START", "ON_THE_WAY"]) }).strict().parse(req.body);
  const order = await target(req);
  await deliverOwn({ ...order, ...body });
  res.json(await directOrderCard(order));
});

router.get("/delivery-jobs", open, requireAuth, async (req, res) => {
  res.json(await driverJobs(req.actor!.id, (await marketFor(req)).id));
});

router.post("/delivery-jobs/:id", open, requireAuth, async (req, res) => {
  const body = z.object({ action: z.enum(DRIVER_ACTIONS), code: z.string().regex(/^\d{4}$/).optional(), fare: z.string().trim().min(1).max(20).optional(), problem: z.enum(PROBLEM_KINDS).optional(), reason: z.enum(DECLINE_REASONS).optional(), photo: z.string().min(10).max(300).optional() }).strict().parse(req.body);
  const market = await marketFor(req);
  await answerJob({ actorId: req.actor!.id, id: String(req.params.id).slice(0, 80), market, ...body });
  res.json(await driverJobs(req.actor!.id, market.id));
});

router.post("/direct-orders/:id/steps", open, requireAuth, async (req, res) => {
  const { step } = z.object({ step: z.enum(DIRECT_STEPS) }).strict().parse(req.body);
  const order = await target(req);
  await directOrderStep({ ...order, step });
  res.json(await directOrderCard(order));
});

export default router;
