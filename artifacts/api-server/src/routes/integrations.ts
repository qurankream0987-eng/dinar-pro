/**
 * DINAR NEXT pre-integration: operator readiness of every integration, the subscription plan
 * preview / checkout contract, and the billing webhook intake. Nothing here reports a provider
 * as connected unless an adapter is actually registered, and nothing simulates a payment.
 */
import { paymentStatus } from "../lib/payment-status";
import { canSendEmail } from "../lib/resend-email";
import { randomUUID } from "node:crypto";
import { recentWebSearchUsage } from "../ai/search-providers";
import { embeddingUsageReport, recentEmbeddingUsage } from "../ai/semantic-embeddings";
import { Router, type RequestHandler } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { businessSubscriptions, db, promotionProducts } from "@workspace/db";
import { requireAuth } from "../lib/auth";
import { marketFor } from "../lib/markets";
import { INTEGRATION_READINESS_MATRIX, providerDeploymentEnvironment } from "../lib/market-capability-registry";
import { describeAIModelReadiness } from "../ai/model-gateway";
import { addModelPrice, aiSpendSummary, listModelPrices, spendRequired } from "../lib/ai-spend";
import { aiCostDashboard, costDashboardWindow } from "../lib/ai-cost-dashboard";
import { monitoringStatus } from "../lib/monitoring";
import { aiUsagePolicyFor } from "../lib/ai-usage";
import { accessPlanFor, aiPlanFor, assertPlanEligibility, businessPlans } from "../lib/business";
import { getCommercialPolicy } from "../lib/commercial-policy";
import { planChangeKind, planCodeOfProduct } from "../lib/subscription-plans";
import { subscriptionEconomics } from "../lib/subscription-economics";
import { quotaOfferView, startExtraCheckout } from "../lib/paid-extras";
import { cardChargeState, cardFields, chargeSavedCard, confirmCardSetup, forgetCard, jassimPayEnabled, savedCardView, saveTypedCard, startCardSetup } from "../lib/saved-card";
import { configuredAppOrigin, startSubscriptionCheckout, subscriptionCheckoutStatus } from "../lib/subscription-checkout";
import { getSubscriptionBillingProvider, planChangePreview, receiveBillingWebhook, subscriptionBillingStatus, tierOfEntitlements } from "../lib/subscription-billing";
import { retentionPolicy } from "../lib/privacy-rights";

const router = Router();
const fail = (status: number, message: string, code?: string) => Object.assign(new Error(message), { status, expose: true, ...(code ? { code } : {}) });
const requireAdmin: RequestHandler = (req, res, next) => {
  if (req.actor?.role !== "ADMIN") {
    res.status(403).json({ error: "هذه الصفحة متاحة لإدارة السوق فقط" });
    return;
  }
  next();
};

router.get("/admin/integrations/readiness", requireAuth, requireAdmin, async (req, res) => {
  const market = await marketFor(req);
  const policy = await aiUsagePolicyFor(market);
  const billing = subscriptionBillingStatus();
  res.json({
    deploymentEnvironment: providerDeploymentEnvironment() ?? "UNLABELLED",
    liveProvidersEnabled: process.env.DINAR_LIVE_PROVIDERS_ENABLED === "true",
    families: INTEGRATION_READINESS_MATRIX.map((entry) => ({
      ...entry,
      // Only a registered adapter counts as connected; credentials alone never do.
      connected: entry.family === "SUBSCRIPTION_BILLING" ? billing.connected : entry.family === "MONITORING" ? monitoringStatus().connected : false,
    })),
    ai: describeAIModelReadiness(),
    aiUsagePolicy: { approved: policy.approved, version: (policy as { version?: number }).version ?? null },
    aiSpend: { ...(await aiSpendSummary(policy, new Date(), market.id)), required: spendRequired() },
    billing,
    retention: { approved: retentionPolicy().approved },
  });
});

// ─── AI model prices: entered by an admin from the provider's published price or contract ───

const micros = z.number().int().min(0).max(1_000_000_000_000);
const ModelPriceBody = z
  .object({
    provider: z.string().min(1).max(120),
    model: z.string().min(1).max(120),
    currencyCode: z.string().regex(/^[A-Z]{3}$/),
    inputPerMillionMicros: micros,
    outputPerMillionMicros: micros,
    cachedInputPerMillionMicros: micros.nullable().optional(),
    cacheWriteInputPerMillionMicros: micros.nullable().optional(),
    cacheWrite12hInputPerMillionMicros: micros.nullable().optional(),
    imageUnitMicros: micros.nullable().optional(),
    audioSecondMicros: micros.nullable().optional(),
    requestMicros: micros.optional(),
    source: z.enum(["PROVIDER_PUBLISHED", "CONTRACT"]),
    // Where the number came from (price page URL or contract clause), so it can be checked.
    sourceReference: z.string().trim().min(5).max(300),
    effectiveFrom: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

router.get("/admin/ai/model-prices", requireAuth, requireAdmin, async (_req, res) => {
  res.json({ prices: await listModelPrices() });
});

// Embeddings usage for operational reports: the last 30 days from embedding_usage_daily plus today's caps.
router.get("/admin/ai/embedding-usage", requireAuth, requireAdmin, async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const current = embeddingUsageReport();
  res.json({
    enabled: Boolean(current),
    limits: current ? { callLimit: current.callLimit, tokenLimit: current.tokenLimit } : null,
    days: (await recentEmbeddingUsage(30)).map((row) => ({
      day: row.day, endpoint: row.endpoint, model: row.model, calls: row.calls, texts: row.texts, inputTokens: row.inputTokens,
      estimatedCostUsd: row.estimatedCostMicros === null ? null : row.estimatedCostMicros / 1_000_000, limitedCalls: row.limitedCalls,
    })),
    webSearch: await recentWebSearchUsage(30),
  });
});

// Cost PR-2: the owner's AI cost dashboard, aggregated from ai_cost_events; no conversation text.
router.get("/admin/ai/cost-dashboard", requireAuth, requireAdmin, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await aiCostDashboard(costDashboardWindow(req.query)));
});

router.post("/admin/ai/model-prices", requireAuth, requireAdmin, async (req, res) => {
  const body = ModelPriceBody.parse(req.body);
  const created = await addModelPrice(req.actor!.id, { ...body, effectiveFrom: body.effectiveFrom ? new Date(body.effectiveFrom) : new Date() });
  res.status(201).json(created);
});

router.get("/business/plan-change-preview", requireAuth, async (req, res) => {
  const planId = z.string().min(1).max(80).parse(req.query.planId);
  const market = await marketFor(req);
  const plan = (await businessPlans(market)).find((item) => item.id === planId);
  if (!plan) throw fail(404, "خطة جاسم بزنس غير متاحة في سوقك", "PRODUCT_DISABLED");
  const current = await aiPlanFor(req.actor!.id, market);
  const access = await accessPlanFor(req.actor!.id, market);
  const policy = await aiUsagePolicyFor(market);
  const plans = (await getCommercialPolicy(market.id)).subscriptionPlans;
  res.json({
    plan: { id: plan.id, name: plan.name, planCode: plan.planCode, priceLabel: plan.priceLabel, durationDays: plan.durationDays },
    current: { tier: current.tier, plan: access.plan, periodEnd: current.periodEnd?.toISOString() ?? null },
    change: planChangePreview(current, tierOfEntitlements(plan.businessEntitlements ?? [])),
    ...(plan.planCode ? { planChange: planChangeKind(plans, access.plan, plan.planCode) } : {}),
    allowancesApproved: policy.approved,
    billing: subscriptionBillingStatus(),
  });
});

/**
 * Real checkout preparation. Without a registered billing adapter it refuses with
 * BILLING_PROVIDER_NOT_CONNECTED: no subscription row, no charge, no simulated success.
 */
router.post("/business/subscription-checkout", requireAuth, async (req, res) => {
  const body = z.object({ planId: z.string().min(1).max(80), idempotencyKey: z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/), businessId: z.string().uuid().optional(), conversationId: z.string().min(1).max(80).optional() }).strict().parse(req.body);
  const market = await marketFor(req);
  const result = await startSubscriptionCheckout({ actorId: req.actor!.id, market, ...body, origin: configuredAppOrigin() });
  // PENDING grants nothing: entitlements start only from a verified SUBSCRIPTION_ACTIVATED webhook.
  res.status(201).json(result);
});

/** A one-time extra (voice top-up, more listings): opens the provider's page; nothing is given before its signed event. */
router.get("/account/quota-offer", requireAuth, async (req, res) => {
  res.set("Cache-Control", "no-store").json((await quotaOfferView(req.actor!.id, await marketFor(req))) ?? { offers: [], upgrades: [] });
});
router.post("/account/extras/checkout", requireAuth, async (req, res) => {
  const { product } = z.object({ product: z.enum(["VOICE_TOPUP", "EXTRA_LISTINGS", "SALES_STORE_WEEK", "SALES_STORE_MONTH"]) }).strict().parse(req.body);
  res.status(201).json(await startExtraCheckout({ userId: req.actor!.id, market: await marketFor(req), product }));
});

const CheckoutId = z.string().regex(/^ch_[A-Za-z0-9]{1,80}$/);
/** The payment card asks what was confirmed; the answer is our record of the provider's signed events. */
router.get("/account/payments/:checkoutId", requireAuth, async (req, res) => {
  const checkoutId = CheckoutId.parse(req.params.checkoutId);
  const status = await paymentStatus(req.actor!.id, checkoutId);
  if (!status) throw Object.assign(new Error("عملية الدفع غير موجودة"), { status: 404, code: "PAYMENT_NOT_FOUND", expose: true });
  // The buyer's own confirmed email fills the payment form; it leaves only while there is something to pay.
  const { email, emailVerifiedAt } = req.actor!;
  const pending = status.state === "PENDING";
  const savedCard = await savedCardView(req.actor!.id);
  const fields = pending && status.price ? cardFields(status.price) : undefined;
  const form = email && emailVerifiedAt ? fields : undefined;
  // One rule for every way to pay (secure fields, the ready form, a subscription): the account's email is
  // confirmed once first, where a code can be sent.
  const confirmEmail = pending && !(email && emailVerifiedAt) && Boolean(cardFields()) && canSendEmail();
  const charge = pending && savedCard ? await cardChargeState(checkoutId) : undefined;
  res.set("Cache-Control", "no-store").json({ ...status, ...(pending && email && emailVerifiedAt ? { email } : {}), ...(savedCard ? { savedCard } : {}), ...(charge ? { charge } : {}), ...(form ? { form } : {}), ...(confirmEmail ? { confirmEmail } : {}) });
});
/** «نعم» to the price on the card: charges the saved card for this checkout only, at that price only. */
router.post("/account/payments/:checkoutId/charge", requireAuth, async (req, res) => {
  const checkoutId = CheckoutId.parse(req.params.checkoutId);
  const price = z.object({ priceMinor: z.number().int().positive(), currencyCode: z.string().regex(/^[A-Z]{3}$/) }).strict().parse(req.body);
  res.set("Cache-Control", "no-store").json(await chargeSavedCard({ userId: req.actor!.id, checkoutId, ...price }));
});
/** The card typed in the provider's secure fields: a single-use token comes here, never a card number. */
const CardToken = z.string().regex(/^ctok_[A-Za-z0-9_-]{1,200}$/);
const needEmail = () => Object.assign(new Error("أكّد بريدك في حسابك أولًا."), { status: 409, code: "EMAIL_NOT_CONFIRMED", expose: true });
router.post("/account/payments/:checkoutId/confirm", requireAuth, async (req, res) => {
  const checkoutId = CheckoutId.parse(req.params.checkoutId);
  const { confirmationToken: token, ...price } = z.object({ confirmationToken: CardToken, priceMinor: z.number().int().positive(), currencyCode: z.string().regex(/^[A-Z]{3}$/) }).strict().parse(req.body);
  const { id: userId, email, emailVerifiedAt } = req.actor!;
  if (!email || !emailVerifiedAt) throw needEmail();
  res.set("Cache-Control", "no-store").json(await chargeSavedCard({ userId, checkoutId, ...price, typed: { token, email } }));
});
/** The saved card: opened with the person's consent, confirmed from the provider, deleted at any time. */
router.post("/account/saved-card/setup", requireAuth, async (req, res) => {
  const { email, emailVerifiedAt } = req.actor!;
  const { hosted } = z.object({ consent: z.literal(true), hosted: z.literal(true).optional() }).strict().parse(req.body);
  if (!(email && emailVerifiedAt) && jassimPayEnabled() && cardFields() && canSendEmail()) return void res.set("Cache-Control", "no-store").json({ confirmEmail: true });
  res.status(201).set("Cache-Control", "no-store").json({ ...(await startCardSetup(req.actor!.id, Boolean(!hosted && email && emailVerifiedAt))), ...(email && emailVerifiedAt ? { email } : {}) });
});
router.post("/account/saved-card/confirm", requireAuth, async (req, res) => {
  const { confirmationToken } = z.object({ confirmationToken: CardToken.optional() }).strict().parse(req.body ?? {});
  const { id: userId, email, emailVerifiedAt } = req.actor!;
  if (confirmationToken) {
    if (!email || !emailVerifiedAt) throw needEmail();
    return void res.status(202).set("Cache-Control", "no-store").json(await saveTypedCard(userId, confirmationToken, email));
  }
  const saved = await confirmCardSetup(userId);
  res.status(saved ? 200 : 202).set("Cache-Control", "no-store").json(saved ?? { pending: true });
});
router.delete("/account/saved-card", requireAuth, async (req, res) => {
  res.set("Cache-Control", "no-store").json(await forgetCard(req.actor!.id));
});

/** The return page asks the server; `?checkout=` in the URL is only a pointer, never proof of payment. */
router.get("/business/subscription-checkout/:subscriptionId", requireAuth, async (req, res) => {
  const subscriptionId = z.string().uuid().parse(req.params.subscriptionId);
  res.json(await subscriptionCheckoutStatus({ actorId: req.actor!.id, subscriptionId }));
});

/** D1.6: what each plan could cost DINAR in AI at full use, from configured prices only. */
router.get("/admin/subscription-plans/economics", requireAuth, requireAdmin, async (req, res) => {
  const marketId = z.string().regex(/^[A-Z]{2,8}$/).optional().parse(typeof req.query.marketId === "string" ? req.query.marketId : undefined);
  res.json(await subscriptionEconomics(marketId ?? ""));
});

router.post("/billing/webhooks/:providerKey", async (req, res) => {
  const providerKey = z.string().regex(/^[a-z0-9-]{2,40}$/).parse(req.params.providerKey);
  res.json(await receiveBillingWebhook(providerKey, req.body));
});

export default router;
