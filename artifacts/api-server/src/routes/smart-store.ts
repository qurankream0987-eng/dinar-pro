/** Smart store cards: issue from Jassim listings, read, and apply browser events (owner only). */
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { marketFor } from "../lib/markets";
import { guestSmartStoreCard, handleSmartStoreEvent, issueSmartStoreCard, readSmartStoreCard, smartStoreCardForMessage, smartStoreCardsEnabled } from "../lib/smart-store-cards";
import { AUTH_RATE_LIMIT_SCOPE, consumeRateLimit, normalizeClientIp } from "../lib/auth-rate-limiter";

const router = Router();
const uuid = z.string().uuid();

router.post("/smart-store/cards", requireAuth, async (req, res) => {
  const body = z
    .object({ listingIds: z.array(z.string().regex(/^[A-Za-z0-9_.:-]{1,80}$/)).min(1).max(24), conversationId: z.string().min(1).max(80).optional(), understood: z.array(z.string().min(1).max(60)).max(8).optional() })
    .strict()
    .parse(req.body);
  res.status(201).set("Cache-Control", "no-store").json(await issueSmartStoreCard({ actorId: req.actor!.id, market: await marketFor(req), ...body }));
});
router.get("/smart-store/cards", requireAuth, async (req, res) => {
  const messageId = z.string().min(1).max(80).regex(/^[A-Za-z0-9_.:-]+$/).parse(req.query.messageId);
  res.set("Cache-Control", "no-store").json({ card: await smartStoreCardForMessage(req.actor!.id, messageId) });
});
router.get("/smart-store/cards/:id", requireAuth, async (req, res) => {
  res.set("Cache-Control", "no-store").json(await readSmartStoreCard(req.actor!.id, uuid.parse(req.params.id)));
});
router.post("/smart-store/cards/:id/events", requireAuth, async (req, res) => {
  const cardId = uuid.parse(req.params.id);
  if (!req.body || typeof req.body !== "object" || (req.body as { cardId?: unknown }).cardId !== cardId) {
    res.status(400).json({ error: "تحقق من البيانات المدخلة" });
    return;
  }
  const result = await handleSmartStoreEvent({ actorId: req.actor!.id, market: await marketFor(req), event: req.body });
  // 409: the tap did not apply — a stale revision, or prices changed (the current card comes back either way).
  res.status(("stale" in result && result.stale) || ("priceChanged" in result && result.priceChanged) ? 409 : 200).set("Cache-Control", "no-store").json(result);
});

/**
 * Guest-first (G3): a smart store card for a guest, rebuilt from live listings with the guest's taps
 * replayed (guestSmartStoreCard). Nothing is stored, nothing is added to a cart, and it shares the
 * guest preview's own rate limit (no new budget).
 */
router.post("/smart-store/guest-cards", async (req, res) => {
  if (!smartStoreCardsEnabled()) {
    res.status(404).json({ error: "غير متاح" });
    return;
  }
  const limited = await consumeRateLimit([{ scope: AUTH_RATE_LIMIT_SCOPE.guestAiPreview, value: normalizeClientIp(req.ip || req.socket.remoteAddress || "") }], 900);
  if (limited) {
    res.setHeader("Retry-After", String(limited.retryAfterSeconds));
    res.status(429).json({ error: "طلبات كثيرة. حاول لاحقًا." });
    return;
  }
  const body = z
    .object({
      cardId: uuid,
      listingIds: z.array(z.string().regex(/^[A-Za-z0-9_.:-]{1,80}$/)).min(1).max(8),
      understood: z.array(z.string().min(1).max(60)).max(8).optional(),
      events: z.array(z.record(z.string(), z.unknown())).max(30).optional(),
    })
    .strict()
    .parse(req.body);
  res.set("Cache-Control", "no-store").json({ card: await guestSmartStoreCard({ market: await marketFor(req), ...body }) });
});

export default router;
