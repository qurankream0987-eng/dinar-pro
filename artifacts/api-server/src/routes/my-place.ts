/** The account's own saved place (lib/my-place.ts): read, save after consent, and forget. */
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { areaChoices } from "../ai/places";
import { marketFor } from "../lib/markets";
import { forgetPlace, myPlaceEnabled, PLACE_NOTICE_VERSION, savedPlace, savePlace, type SavedPlace } from "../lib/my-place";

const router = Router();
// The point itself is not sent back: the page needs only the name.
const view = (place?: SavedPlace) => ({ place: place ? { label: place.label, updatedAt: place.updatedAt.toISOString() } : null });
const version = z.string().max(80);
const Body = z.union([
  z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), version }).strict(),
  z.object({ name: z.string().min(2).max(60), version }).strict(),
]);

/**
 * Public: the names a user can pick when the device gives no point. A country without place data gets the
 * names of the market in use, and `optional`, because its user may live outside that market.
 */
router.get("/place-areas", async (req, res): Promise<void> => {
  if (!myPlaceEnabled()) return void res.status(404).json({ error: "هذه الميزة غير متاحة" });
  const own = areaChoices(String(req.query.country ?? ""));
  if (own.length) return void res.json({ areas: own, optional: false });
  res.json({ areas: areaChoices((await marketFor(req)).id), optional: true });
});

router.get("/account/place", requireAuth, async (req, res): Promise<void> => {
  res.set("Cache-Control", "no-store").json(view(await savedPlace(req.actor!.id)));
});
router.put("/account/place", requireAuth, async (req, res): Promise<void> => {
  if (!myPlaceEnabled()) return void res.status(404).json({ error: "هذه الميزة غير متاحة" });
  const body = Body.parse(req.body);
  if (body.version !== PLACE_NOTICE_VERSION) return void res.status(409).json({ error: "تغيّر نص الموافقة. حدّث الصفحة ثم وافق من جديد.", code: "STALE_NOTICE" });
  res.set("Cache-Control", "no-store").json(view(await savePlace(req.actor!.id, (await marketFor(req)).id, body)));
});
router.delete("/account/place", requireAuth, async (req, res): Promise<void> => {
  await forgetPlace(req.actor!.id, "API");
  res.set("Cache-Control", "no-store").json(view());
});
export default router;
