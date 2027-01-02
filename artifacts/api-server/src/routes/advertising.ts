/**
 * Welcome-screen sponsored cards and buyer-authorised demand requests («نبّهني إذا توفر»).
 * Every route is the signed-in user's own data; another user's ids are 404.
 */
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { hasPaidPlan } from "../lib/business";
import { marketFor } from "../lib/markets";
import { majorToMinor } from "../lib/commercial-policy";
import { dismissWelcomeCards, displayPlacementCards, displayPlacementEngagement, displayPlacementImpression, welcomeSponsoredCards } from "../lib/welcome-ads";
import { clearAdInterests, getAdPersonalization, hasDecidedAdPersonalization, listAdInterests, RETENTION_DAYS, setAdPersonalization } from "../lib/ad-interests";
import { AD_PREFERENCE_PLACEMENTS, ALL_ADS } from "../lib/ads/ad-preferences";
import { preferenceCardFor, readAdPreferences, setAdPreferenceFor, setAllAdsFor } from "../lib/ad-preferences-store";
import {
  DEMAND_REQUEST_DISCLOSURE,
  deleteDemandRequest,
  demandCampaignReach,
  listDemandMatches,
  listDemandRequests,
  optOutDemandRequest,
  saveDemandRequest,
} from "../lib/demand-requests";

const router = Router();
const id = z.string().uuid();

/** `key`: the empty conversation's id, or the client's nonce for the new-conversation screen. */
router.get("/ai/welcome-sponsored", requireAuth, async (req, res) => {
  const query = z.object({ key: id, conversationId: id.optional() }).strict().parse(req.query);
  const result = await welcomeSponsoredCards({ actorId: req.actor!.id, welcomeKey: query.key, conversationId: query.conversationId, market: await marketFor(req) });
  res.set("Cache-Control", "no-store").json(result);
});

// Jassim Ads Phase 1: hero carousel and sidebar card (P5: and the strip above the conversation, TOP_BAR). Signed-out visitors allowed (owner decision);
// only a signed-in viewer who turned interest-based ads on gets a personal order, and only between equal ads. Nothing unless DINAR_JASSIM_ADS is on.
router.get("/ads/placements", async (req, res) => {
  const query = z
    .object({
      // The shared shelf's four shapes are served by the same route and the same engine.
      slot: z.enum(["HERO", "SIDEBAR", "TOP_BAR", "STORE_BOOST", "FEATURED_STORE", "CATEGORY_SPONSORSHIP", "SEASONAL"]),
      categoryId: z.string().min(1).max(80).optional(),
      conversationId: z.string().uuid().optional(),
      // What is on the viewer's screen: the search words and the listings already shown. They only narrow the ads.
      q: z.string().trim().max(200).optional(),
      shown: z.string().max(2400).optional(),
      results: z.literal("1").optional(),
    })
    .strict()
    .parse(req.query);
  // conversationId: the viewer's own open conversation; its context is read server-side, owner-checked.
  const result = await displayPlacementCards({ placement: query.slot, market: await marketFor(req), viewerId: req.actor?.id, categoryId: query.categoryId, conversationId: query.conversationId, search: query.q || undefined, resultsOnScreen: query.results === "1", shownIds: query.shown?.split(",").filter(Boolean).slice(0, 48) });
  res.set("Cache-Control", "no-store").json(result);
});

// An ad really seen on the screen (2026-12-28); the page reports it, the server checks and counts it.
router.post("/ads/placements/impression", async (req, res) => {
  const body = z
    .object({
      slot: z.enum(["HERO", "SIDEBAR", "TOP_BAR", "STORE_BOOST", "FEATURED_STORE", "CATEGORY_SPONSORSHIP", "SEASONAL"]),
      promotionId: z.string().uuid(),
      kind: z.enum(["LISTING", "STORE"]),
    })
    .strict()
    .parse(req.body);
  res.json(await displayPlacementImpression({ placement: body.slot, promotionId: body.promotionId, kind: body.kind, market: await marketFor(req), viewerId: req.actor?.id }));
});

// 0084: a click on a hero/sidebar card (listing or store), recorded server-side; returns where to go.
router.post("/ads/placements/engagement", async (req, res) => {
  const body = z
    .object({
      slot: z.enum(["HERO", "SIDEBAR", "TOP_BAR", "STORE_BOOST", "FEATURED_STORE", "CATEGORY_SPONSORSHIP", "SEASONAL"]),
      promotionId: z.string().uuid(),
      kind: z.enum(["LISTING", "STORE"]),
      resumed: z.literal(true).optional(),
    })
    .strict()
    .parse(req.body);
  res.json(
    await displayPlacementEngagement({
      ...(body.resumed ? { resumed: true } : {}),
      placement: body.slot,
      promotionId: body.promotionId,
      kind: body.kind,
      market: await marketFor(req),
      viewerId: req.actor?.id,
      click: { ip: req.ip ?? null, userAgent: req.headers["user-agent"] ?? null },
    }),
  );
});

router.post("/ai/welcome-sponsored/dismiss", requireAuth, async (req, res) => {
  const body = z.object({ key: id }).strict().parse(req.body);
  res.json(await dismissWelcomeCards({ actorId: req.actor!.id, welcomeKey: body.key }));
});

/** Interest-based ads: the viewer's own switch and the interests they can see and erase. */
router.get("/account/ad-personalization", requireAuth, async (req, res) => {
  const userId = req.actor!.id;
  res.set("Cache-Control", "no-store").json({
    status: await getAdPersonalization(userId),
    decided: await hasDecidedAdPersonalization(userId),
    retentionDays: RETENTION_DAYS,
    interests: await listAdInterests(userId),
  });
});

router.put("/account/ad-personalization", requireAuth, async (req, res) => {
  const body = z.object({ status: z.enum(["ON", "OFF"]) }).strict().parse(req.body);
  res.json(await setAdPersonalization(req.actor!.id, body.status));
});

router.post("/account/ad-interests/clear", requireAuth, async (req, res) => {
  z.object({}).strict().parse(req.body ?? {});
  await clearAdInterests(req.actor!.id);
  res.json({ cleared: true });
});

/**
 * Ads preferences: the viewer's own per-placement switch. The card and a chat sentence write the
 * same rows; neither can change a campaign.
 */
router.get("/account/ad-preferences", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  const [preferences, card] = await Promise.all([readAdPreferences(req.actor!.id), preferenceCardFor(req.actor!.id, market.id)]);
  res.set("Cache-Control", "no-store").json({ preferences, card });
});

router.put("/account/ad-preferences", requireAuth, async (req, res) => {
  const body = z
    .object({ placement: z.enum([ALL_ADS, ...AD_PREFERENCE_PLACEMENTS] as [string, ...string[]]), visible: z.boolean() })
    .strict()
    .parse(req.body);
  const market = await marketFor(req);
  if (body.placement === ALL_ADS) {
    if (!(await hasPaidPlan(req.actor!.id, market.id))) throw Object.assign(new Error("إيقاف كل الإعلانات متاح لمشتركي Go وPro"), { status: 403 });
    await setAllAdsFor(req.actor!.id, body.visible);
  } else await setAdPreferenceFor(req.actor!.id, body.placement, body.visible);
  const [preferences, card] = await Promise.all([readAdPreferences(req.actor!.id), preferenceCardFor(req.actor!.id, market.id)]);
  res.set("Cache-Control", "no-store").json({ preferences, card });
});

router.get("/demand-requests/disclosure", (_req, res) => {
  res.json({ disclosure: DEMAND_REQUEST_DISCLOSURE });
});

router.post("/demand-requests", requireAuth, async (req, res) => {
  const body = z.object({
    needText: z.string().trim().min(2).max(200),
    city: z.string().trim().min(2).max(60).optional(),
    priceMax: z.string().regex(/^\d{1,9}(?:\.\d{1,3})?$/).optional(),
    categoryId: z.string().min(1).max(80).optional(),
    consent: z.literal(true),
  }).strict().parse(req.body);
  const market = await marketFor(req);
  const priceMaxMinor = body.priceMax ? majorToMinor(Number(body.priceMax), market.minorUnitScale) : undefined;
  if (priceMaxMinor !== undefined && !Number.isSafeInteger(priceMaxMinor)) throw Object.assign(new Error("سعر غير صالح"), { status: 400, expose: true });
  res.status(201).json(await saveDemandRequest({ buyerId: req.actor!.id, market, needText: body.needText, city: body.city, priceMaxMinor, categoryId: body.categoryId, consent: body.consent }));
});

router.get("/demand-requests", requireAuth, async (req, res) => {
  res.json({ requests: await listDemandRequests(req.actor!.id) });
});

router.get("/demand-requests/matches", requireAuth, async (req, res) => {
  res.json({ matches: await listDemandMatches(req.actor!.id, await marketFor(req)) });
});

router.post("/demand-requests/:requestId/opt-out", requireAuth, async (req, res) => {
  res.json(await optOutDemandRequest(req.actor!.id, id.parse(req.params.requestId)));
});

router.delete("/demand-requests/:requestId", requireAuth, async (req, res) => {
  res.json(await deleteDemandRequest(req.actor!.id, id.parse(req.params.requestId)));
});

router.get("/promotions/:promotionId/demand-reach", requireAuth, async (req, res) => {
  res.json(await demandCampaignReach(req.actor!.id, id.parse(req.params.promotionId)));
});

export default router;
