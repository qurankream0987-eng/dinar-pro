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

import {
  getNotificationSettings,
  getUnreadUpdates,
  markUpdatesRead,
  updateNotificationSettings,
} from "../lib/notify-store";

const SettingsPatchBody = z
  .object({
    dealsEnabled: z.boolean().optional(),
    ordersEnabled: z.boolean().optional(),
    adsEnabled: z.boolean().optional(),
    billingEnabled: z.boolean().optional(),
    adminEnabled: z.boolean().optional(),
    adDailyStatsEnabled: z.boolean().optional(),
    quietHoursEnabled: z.boolean().optional(),
    quietHoursStart: z.number().int().min(0).max(1439).optional(),
    quietHoursEnd: z.number().int().min(0).max(1439).optional(),
    timezone: z.string().min(1).max(64).optional(),
  })
  .strict();

const MarkReadBody = z
  .object({
    ids: z.array(z.string().uuid()).max(50).optional(),
  })
  .strict();

router.put("/push/preferences", requireAuth, async (req, res) => {
  const body = PrefsBody.parse(req.body);
  res.json({ enabled: pushEnabled(), categories: await setPushPreferences(req.actor!.id, body) });
});

router.get("/push/settings", requireAuth, async (req, res) => {
  res.json({ enabled: pushEnabled(), settings: await getNotificationSettings(req.actor!.id) });
});

router.put("/push/settings", requireAuth, async (req, res) => {
  const body = SettingsPatchBody.parse(req.body);
  res.json({ enabled: pushEnabled(), settings: await updateNotificationSettings(req.actor!.id, body) });
});

router.get("/push/updates", requireAuth, async (req, res) => {
  const limitRaw = Number(req.query.limit ?? 10);
  const limit = Number.isFinite(limitRaw) ? limitRaw : 10;
  res.json(await getUnreadUpdates(req.actor!.id, limit));
});

router.post("/push/updates/read", requireAuth, async (req, res) => {
  const body = MarkReadBody.parse(req.body ?? {});
  res.json(await markUpdatesRead(req.actor!.id, body.ids));
});

export default router;
