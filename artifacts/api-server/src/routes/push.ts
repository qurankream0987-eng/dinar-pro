/** G-15 push device tokens and per-category preferences. Signed-in accounts only; flag DINAR_PUSH. */
import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { AUTH_RATE_LIMIT_SCOPE, consumeRateLimit } from "../lib/auth-rate-limiter";
import {
  deletePushToken,
  deletePushTokenById,
  getPushClientConfig,
  getPushPreferences,
  listPushTokens,
  PUSH_CATEGORIES,
  PUSH_PLATFORMS,
  pushEnabled,
  registerPushToken,
  setPushPreferences,
} from "../lib/push";

const router: IRouter = Router();
const TokenBody = z.object({ token: z.string().min(20).max(4096), platform: z.enum(PUSH_PLATFORMS) }).strict();
const DeleteBody = z.object({ token: z.string().min(1).max(4096) }).strict();
const PrefsBody = z.object(Object.fromEntries(PUSH_CATEGORIES.map((c) => [c, z.boolean().optional()])) as Record<(typeof PUSH_CATEGORIES)[number], z.ZodOptional<z.ZodBoolean>>).strict();

router.post("/push/tokens", requireAuth, async (req, res) => {
  const body = TokenBody.parse(req.body);
  const decision = await consumeRateLimit([{ scope: AUTH_RATE_LIMIT_SCOPE.pushTokenUser, value: req.actor!.id }], 15 * 60, 20);
  if (decision) {
    res.setHeader("Retry-After", String(decision.retryAfterSeconds));
    res.status(429).json({ error: "طلبات كثيرة. حاول لاحقًا.", code: "RATE_LIMITED" });
    return;
  }
  res.json(await registerPushToken({ userId: req.actor!.id, token: body.token, platform: body.platform }));
});

router.delete("/push/tokens", requireAuth, async (req, res) => {
  const body = DeleteBody.parse(req.body);
  res.json(await deletePushToken({ userId: req.actor!.id, token: body.token }));
});

router.get("/push/preferences", requireAuth, async (req, res) => {
  res.json({ enabled: pushEnabled(), categories: await getPushPreferences(req.actor!.id) });
});

router.get("/push/config", requireAuth, async (_req, res) => {
  res.json(getPushClientConfig());
});

router.get("/push/tokens", requireAuth, async (req, res) => {
  res.json({ devices: await listPushTokens(req.actor!.id) });
});

router.delete("/push/tokens/:id", requireAuth, async (req, res) => {
  // The id is a token row UUID; deletion is scoped to the signed-in owner (no cross-account delete).
  const id = z.string().uuid().parse(String(req.params.id));
  res.json(await deletePushTokenById({ userId: req.actor!.id, id }));
});

router.put("/push/preferences", requireAuth, async (req, res) => {
  const body = PrefsBody.parse(req.body);
  res.json({ enabled: pushEnabled(), categories: await setPushPreferences(req.actor!.id, body) });
});

export default router;
