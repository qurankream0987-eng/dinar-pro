/**
 * Payment Preferences & Agreement. Buyer and seller agree how they settle; JassimAI never receives
 * or holds the money. Every read and write is scoped to the order's two parties (404 otherwise);
 * catalog changes and status corrections are admin-only and always carry a reason.
 */
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { marketFor } from "../lib/markets";
import { COUNTRY_SEED, resolveCountry } from "../lib/deal-payments/catalog";
import { recordCatalogChange } from "../lib/deal-payments/admin";
import { dealPaymentsEnabled, dealTermsEnabled } from "../lib/deal-payments/flag";
import { adminDecideClassification, CLASSIFICATION_LABELS_AR, declareSellerClassification, resolveSellerClassification } from "../lib/seller-classification";
import { db } from "@workspace/db";
import { adminSetDealStatus, applyConnectDealAction, applyDealAction, applyTermsAction, connectDealCard, connectDealInstructions, connectSellerDeals, dealCardFor, dealInstructions, sellerMethodsView, setSellerMethods } from "../lib/deal-payments/service";

const router = Router();
const id = (value: unknown) => String(value).slice(0, 80);

const enabled: RequestHandler = (_req, res, next) => {
  if (!dealPaymentsEnabled()) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  next();
};
const noStore: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "private, no-store, no-cache, max-age=0");
  res.set("Pragma", "no-cache");
  next();
};
const requireAdmin: RequestHandler = (req, res, next) => {
  if (req.actor?.role !== "ADMIN") {
    res.status(403).json({ error: "للإدارة فقط" });
    return;
  }
  next();
};

const instructionText = z.string().max(120);
const INSTRUCTION_SHAPE = { beneficiaryName: instructionText, alias: instructionText, phone: instructionText, iban: instructionText, accountNumber: instructionText, bankName: instructionText, walletProvider: instructionText, walletNumber: instructionText, paymentLink: z.string().max(300), note: instructionText };
/** A catalog code (CLIQ, KNET…) or a method a party named (DECLARED:<name>). */
const methodCode = z.string().min(2).max(60).regex(/^(?:[A-Z][A-Z0-9_]{1,39}|DECLARED:[^\s:][^:]{0,49})$/u);
const SellerMethod = z
  .object({
    code: methodCode,
    customLabel: z.string().max(60).nullish(),
    instructions: z
      .object(INSTRUCTION_SHAPE)
      .partial()
      .strict()
      .optional(),
    sharePolicy: z.enum(["ON_REQUEST", "CONFIRMED_BUYERS"]).optional(),
    codAreas: z.array(z.string().max(60)).max(50).optional(),
    paused: z.boolean().optional(),
  })
  .strict();

router.get("/deal-payments/countries", enabled, async (_req, res) => {
  const countries = await Promise.all(COUNTRY_SEED.map((c) => resolveCountry(c.countryCode)));
  res.json({
    countries: countries.filter(Boolean).map((c) => ({
      countryCode: c!.countryCode,
      nameAr: c!.nameAr,
      currencyCode: c!.currencyCode,
      languages: c!.languages,
      status: c!.status,
      methods: c!.methods.map((m) => ({ code: m.code, label: m.labelAr, kind: m.kind, status: m.status, source: m.source, note: m.note, currencies: m.currencies })),
    })),
  });
});

router.get("/deal-payments/seller-methods", enabled, requireAuth, noStore, async (req, res) => {
  res.json(await sellerMethodsView(req.actor!.id, await marketFor(req)));
});
router.put("/deal-payments/seller-methods", enabled, requireAuth, noStore, async (req, res) => {
  const body = z.object({ methods: z.array(SellerMethod).max(20), replace: z.boolean().optional() }).strict().parse(req.body);
  res.json(await setSellerMethods({ sellerId: req.actor!.id, market: await marketFor(req), methods: body.methods, replace: body.replace }));
});

// G-11: with payments off the card is the terms-only record (when DINAR_DEAL_TERMS is on).
const cardEnabled: RequestHandler = (_req, res, next) => {
  if (!dealPaymentsEnabled() && !dealTermsEnabled()) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  next();
};
const termsEnabled: RequestHandler = (_req, res, next) => {
  if (!dealTermsEnabled()) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  next();
};

router.get("/orders/:id/deal-card", cardEnabled, requireAuth, noStore, async (req, res) => {
  res.json(await dealCardFor({ actorId: req.actor!.id, orderId: id(req.params.id), market: await marketFor(req) }));
});

const Action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("CHOOSE"), method: methodCode, customLabel: z.string().max(60).optional() }).strict(),
  z.object({ type: z.literal("PROVIDE_INSTRUCTIONS"), instructions: z.object(INSTRUCTION_SHAPE).partial().strict() }).strict(),
  z.object({ type: z.literal("RESPOND"), accept: z.boolean() }).strict(),
  z.object({ type: z.literal("SHARE_INSTRUCTIONS") }).strict(),
  z.object({ type: z.literal("REPORT_PAID"), note: z.string().max(300).optional() }).strict(),
  z.object({ type: z.literal("CONFIRM_RECEIPT") }).strict(),
  z.object({ type: z.literal("REPORT_NOT_RECEIVED"), note: z.string().max(300).optional() }).strict(),
  z.object({ type: z.literal("COD_COLLECTED") }).strict(),
  z.object({ type: z.literal("CANCEL"), reason: z.string().max(300).optional() }).strict(),
]);
// Protected payment details: never part of the card or the chat history; every rule re-checked.
router.get("/orders/:id/deal-card/instructions", enabled, requireAuth, noStore, async (req, res) => {
  res.json(await dealInstructions({ actorId: req.actor!.id, orderId: id(req.params.id), market: await marketFor(req) }));
});
router.post("/orders/:id/deal-card/actions", enabled, requireAuth, noStore, async (req, res) => {
  const body = z.object({ action: Action, expectedVersion: z.number().int().positive().optional() }).strict().parse(req.body);
  res.json(await applyDealAction({ actorId: req.actor!.id, orderId: id(req.params.id), market: await marketFor(req), action: body.action, expectedVersion: body.expectedVersion }));
});

// Jassim Connect orders (0125): cash on delivery or the business's own CliQ, after the business's own
// system accepted the order. Same actions and checks as a marketplace order; the flag is checked inside.
router.get("/connect/action-confirmations/:id/deal-payment", requireAuth, noStore, async (req, res) => {
  res.json(await connectDealCard({ actorId: req.actor!.id, confirmationId: id(req.params.id), market: await marketFor(req) }));
});
router.get("/connect/action-confirmations/:id/deal-payment/instructions", requireAuth, noStore, async (req, res) => {
  res.json(await connectDealInstructions({ actorId: req.actor!.id, confirmationId: id(req.params.id), market: await marketFor(req) }));
});
router.post("/connect/action-confirmations/:id/deal-payment", requireAuth, noStore, async (req, res) => {
  const body = z.object({ action: Action, expectedVersion: z.number().int().positive().optional() }).strict().parse(req.body);
  res.json(await applyConnectDealAction({ actorId: req.actor!.id, confirmationId: id(req.params.id), market: await marketFor(req), action: body.action, expectedVersion: body.expectedVersion }));
});
router.get("/connect/deal-payments", requireAuth, noStore, async (req, res) => {
  res.json({ cards: await connectSellerDeals({ actorId: req.actor!.id, market: await marketFor(req) }) });
});

// P2 consolidated agreement: propose a version (place/time are the party's own words) or approve the current one.
const TermsBody = z.discriminatedUnion("type", [
  z.object({ type: z.literal("PROPOSE"), place: z.string().max(200).nullish(), time: z.string().max(200).nullish() }).strict(),
  z.object({ type: z.literal("APPROVE"), version: z.number().int().positive().optional() }).strict(),
]);
router.post("/orders/:id/deal-card/terms", termsEnabled, requireAuth, noStore, async (req, res) => {
  const action = TermsBody.parse(req.body);
  res.json(await applyTermsAction({ actorId: req.actor!.id, orderId: id(req.params.id), market: await marketFor(req), action }));
});

router.post("/admin/deal-payments/catalog-changes", enabled, requireAuth, requireAdmin, async (req, res) => {
  const body = z
    .object({
      countryCode: z.string().regex(/^[A-Z]{2}$/),
      methodCode: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/).nullable(),
      status: z.enum(["ACTIVE", "LIMITED", "UNAVAILABLE", "UNDER_REVIEW"]),
      labelAr: z.string().max(60).optional(),
      kind: z.enum(["DIRECT", "COD"]).optional(),
      currencies: z.array(z.string().regex(/^[A-Z]{3}$/)).max(5).optional(),
      sourceReference: z.string().max(300).optional(),
      reason: z.string().min(3).max(500),
    })
    .strict()
    .parse(req.body);
  res.status(201).json(await recordCatalogChange({ ...body, actorId: req.actor!.id }));
});
router.post("/admin/deal-payments/orders/:id/status", enabled, requireAuth, requireAdmin, async (req, res) => {
  const body = z.object({ status: z.enum(["CANCELLED", "DISPUTED", "COMPLETED"]), reason: z.string().min(3).max(500) }).strict().parse(req.body);
  res.json(await adminSetDealStatus({ adminId: req.actor!.id, orderId: id(req.params.id), status: body.status, reason: body.reason }));
});

// Seller classification: what Jassim currently thinks and why; the seller may declare or appeal.
const classificationView = (r: Awaited<ReturnType<typeof resolveSellerClassification>>) => ({
  classification: r.classification,
  label: CLASSIFICATION_LABELS_AR[r.classification],
  confidence: r.confidence,
  source: r.source,
  reason: r.reason,
  signals: r.signals,
  notice: "تصنيف تجاري داخلي لاحتساب العمولة، وليس حكمًا قانونيًا بشأن تسجيل النشاط.",
});
router.get("/seller-classification", requireAuth, noStore, async (req, res) => {
  const market = await marketFor(req);
  res.json(classificationView(await resolveSellerClassification(db, req.actor!.id, market.id)));
});
router.post("/seller-classification/declarations", requireAuth, noStore, async (req, res) => {
  const body = z.object({ classification: z.enum(["PERSONAL_SELLER", "INDIVIDUAL_MERCHANT"]), statement: z.string().min(3).max(300), appeal: z.boolean().optional() }).strict().parse(req.body);
  const market = await marketFor(req);
  res.status(201).json(classificationView(await declareSellerClassification({ sellerId: req.actor!.id, marketId: market.id, ...body })));
});
router.post("/admin/seller-classifications", requireAuth, requireAdmin, async (req, res) => {
  const body = z.object({ sellerId: z.string().min(1).max(80), marketId: z.string().min(1).max(10), classification: z.enum(["PERSONAL_SELLER", "INDIVIDUAL_MERCHANT", "REGISTERED_BUSINESS", "CONNECT_PARTNER", "UNDER_REVIEW"]), reason: z.string().min(3).max(500) }).strict().parse(req.body);
  res.status(201).json(classificationView(await adminDecideClassification({ adminId: req.actor!.id, ...body })));
});

export default router;
