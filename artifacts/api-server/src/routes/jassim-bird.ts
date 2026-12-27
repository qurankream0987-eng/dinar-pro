/**
 * Jassim Bird («جاسم الطائر») endpoints. Every route but /guest is signed-in only and reads or changes
 * the caller's own data; another user's ids answer 404. /guest (PR-A9, flag DINAR_BIRD_ON_REQUEST)
 * shows a visitor a campaign's public face only.
 * Merchant creation and edits run through the Jassim conversation (ai/jassim-bird-turn.ts); these
 * routes are the bird itself, the Reward Pass and the merchant's verification and redemption.
 */
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { marketFor } from "../lib/markets";
import { guestIdFor } from "../lib/guest-policy";
import { guestIdUsageKey } from "../lib/ai-usage";
import {
  answerBird,
  birdCampaignContacts,
  birdCampaignStats,
  birdCooldownFor,
  birdMerchantCard,
  birdRewardPass,
  birdStaffCampaignStats,
  birdStaffCampaigns,
  confirmCashReceived,
  dismissBird,
  exposureViewFor,
  jassimBirdEnabled,
  listManualBirdCampaigns,
  loadOwnBirdCampaign,
  myBirdRewards,
  openBird,
  redeemBirdReward,
  serveAutomaticBird,
  serveGuestBird,
  shareRewardContact,
  startManualBird,
  verifyBirdReward,
  withdrawRewardContact,
} from "../lib/ads/jassim-bird";

const router = Router();
const id = z.string().uuid();

router.use("/jassim-bird", (req, res, next) => {
  if (!jassimBirdEnabled()) {
    // The app asks these two on every load: a switched-off Bird is an ordinary answer, not an error.
    if (req.method === "GET" && (req.path === "/current" || req.path === "/guest")) {
      res.json({ status: "NONE", reason: "DISABLED" });
      return;
    }
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.set("Cache-Control", "no-store");
  next();
});

/** The automatic bird, if one may fly now for this user; otherwise why not and until when. */
router.get("/jassim-bird/current", requireAuth, async (req, res) => {
  res.json(await serveAutomaticBird({ userId: req.actor!.id, market: await marketFor(req) }));
});

/**
 * PR-A9 (DINAR_BIRD_ON_REQUEST): a visitor's automatic bird, the campaign's public face only. A signed-in
 * caller is answered NONE here and uses /current. Tapping it opens sign-up; nothing is recorded as a play.
 */
router.get("/jassim-bird/guest", async (req, res) => {
  if (req.actor) {
    res.json({ status: "NONE", reason: "DISABLED" });
    return;
  }
  res.json(await serveGuestBird({ guestKey: guestIdUsageKey(guestIdFor(req, res)), market: await marketFor(req) }));
});

router.get("/jassim-bird/cooldown", requireAuth, async (req, res) => {
  res.json(await birdCooldownFor(req.actor!.id));
});

// A reloaded play card reads its own exposure live; an ended or foreign one answers 404.
router.get("/jassim-bird/exposures/:exposureId", requireAuth, async (req, res) => {
  const bird = await exposureViewFor({ userId: req.actor!.id, exposureId: id.parse(req.params.exposureId) });
  if (!bird) {
    res.status(404).json({ error: "انتهت هذه الجولة من جاسم الطائر.", code: "EXPOSURE_ENDED" });
    return;
  }
  res.json({ bird });
});

/** The tap on the flying bird: opens its round and starts the time to answer, once. */
router.post("/jassim-bird/exposures/:exposureId/open", requireAuth, async (req, res) => {
  const bird = await openBird({ userId: req.actor!.id, exposureId: id.parse(req.params.exposureId) });
  if (!bird) {
    res.status(404).json({ error: "طار جاسم الطائر قبل أن تفتحه.", code: "EXPOSURE_ENDED" });
    return;
  }
  res.json({ bird });
});

router.post("/jassim-bird/exposures/:exposureId/dismiss", requireAuth, async (req, res) => {
  res.json(await dismissBird({ userId: req.actor!.id, exposureId: id.parse(req.params.exposureId) }));
});

router.post("/jassim-bird/exposures/:exposureId/answer", requireAuth, async (req, res) => {
  const body = z.object({ answer: z.string().max(200), idempotencyKey: z.string().min(8).max(80) }).strict().parse(req.body);
  res.json(await answerBird({ userId: req.actor!.id, exposureId: id.parse(req.params.exposureId), answer: body.answer, idempotencyKey: body.idempotencyKey }));
});

/** Manual discovery: the user asked for Bird campaigns. Lists; starts nothing. */
router.get("/jassim-bird/campaigns", requireAuth, async (req, res) => {
  res.json({ campaigns: await listManualBirdCampaigns({ userId: req.actor!.id, market: await marketFor(req) }) });
});

router.post("/jassim-bird/campaigns/:campaignId/play", requireAuth, async (req, res) => {
  res.json({ bird: await startManualBird({ userId: req.actor!.id, market: await marketFor(req), birdCampaignId: id.parse(req.params.campaignId) }) });
});

// ─── Reward Pass ────────────────────────────────────────────────────────────

router.get("/jassim-bird/rewards", requireAuth, async (req, res) => {
  res.json({ rewards: await myBirdRewards(req.actor!.id) });
});

router.get("/jassim-bird/rewards/:rewardId", requireAuth, async (req, res) => {
  res.json({ reward: await birdRewardPass(req.actor!.id, id.parse(req.params.rewardId)) });
});

router.post("/jassim-bird/rewards/:rewardId/confirm-cash", requireAuth, async (req, res) => {
  res.json({ reward: await confirmCashReceived({ userId: req.actor!.id, rewardId: id.parse(req.params.rewardId) }) });
});

/**
 * A physical prize: the winner chooses to send their number to that campaign's advertiser only, with
 * the consent wording shown on the pass. Withdrawing erases it. Nothing is shared without consent.
 */
router.post("/jassim-bird/rewards/:rewardId/contact", requireAuth, async (req, res) => {
  const body = z.object({ phone: z.string().max(40), consent: z.boolean() }).strict().parse(req.body);
  res.json({ reward: await shareRewardContact({ userId: req.actor!.id, rewardId: id.parse(req.params.rewardId), phone: body.phone, consent: body.consent }) });
});

router.delete("/jassim-bird/rewards/:rewardId/contact", requireAuth, async (req, res) => {
  res.json({ reward: await withdrawRewardContact({ userId: req.actor!.id, rewardId: id.parse(req.params.rewardId) }) });
});

// ─── Merchant ───────────────────────────────────────────────────────────────

const proof = z
  .object({ token: z.string().max(200).optional(), code: z.string().max(40).optional() })
  .strict()
  .refine((value) => Boolean(value.token || value.code), { message: "token or code" });

router.post("/jassim-bird/merchant/verify", requireAuth, async (req, res) => {
  const body = proof.parse(req.body);
  res.json({ check: await verifyBirdReward({ merchantId: req.actor!.id, ...body }) });
});

router.post("/jassim-bird/merchant/redeem", requireAuth, async (req, res) => {
  const body = proof.parse(req.body);
  res.json({ result: await redeemBirdReward({ merchantId: req.actor!.id, ...body }) });
});

/** The live card a conversation card re-reads, so it always shows the stored campaign. */
router.get("/jassim-bird/merchant/campaigns/:campaignId", requireAuth, async (req, res) => {
  const campaign = await loadOwnBirdCampaign(req.actor!.id, id.parse(req.params.campaignId));
  if (!campaign) {
    res.status(404).json({ error: "الحملة غير موجودة" });
    return;
  }
  res.json({ card: await birdMerchantCard(campaign, await marketFor(req)), stats: campaign.status === "DRAFT" ? null : await birdCampaignStats(req.actor!.id, campaign.id) });
});

/** Winners' shared numbers, for the campaign owner only (never employees, never other merchants). */
router.get("/jassim-bird/merchant/campaigns/:campaignId/contacts", requireAuth, async (req, res) => {
  res.json({ contacts: await birdCampaignContacts({ merchantId: req.actor!.id, birdCampaignId: id.parse(req.params.campaignId) }) });
});

// ─── Employee ───────────────────────────────────────────────────────────────
// An employee the merchant granted «business.bird.stats» reads aggregate numbers only; redemption
// goes through /merchant/verify and /merchant/redeem, which accept «business.bird.redeem».

router.get("/jassim-bird/staff/campaigns", requireAuth, async (req, res) => {
  res.json({ campaigns: await birdStaffCampaigns({ employeeId: req.actor!.id }) });
});

router.get("/jassim-bird/staff/campaigns/:campaignId", requireAuth, async (req, res) => {
  res.json({ campaign: await birdStaffCampaignStats({ employeeId: req.actor!.id, birdCampaignId: id.parse(req.params.campaignId) }) });
});

export default router;
