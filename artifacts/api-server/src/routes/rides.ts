/** Jassim Ride inside Connect (DINAR_JASSIM_RIDE): the same steps the chat takes, for the buttons. */
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { marketFor } from "../lib/markets";
import { RIDE_DRIVER_ACTIONS, driverRideAction, driverRideJobs, jassimRideOn, myRide, passengerRideAction, requestRide, rideDrivers, rideView } from "../lib/rides";

const router = Router();
const on: RequestHandler = (_req, res, next) => {
  if (!jassimRideOn()) return void res.status(404).json({ error: "غير متاح." });
  res.set("Cache-Control", "private, no-store");
  next();
};
const text = (max: number) => z.string().trim().min(2).max(max);
const Place = z.object({ city: text(100), area: text(100), details: z.string().trim().max(300).optional() }).strict();

router.get("/rides/drivers", on, requireAuth, async (req, res) => {
  const { city, area } = z.object({ city: text(100), area: text(100) }).strict().parse(req.query);
  res.json({ drivers: await rideDrivers(await marketFor(req), { city, area }, [req.actor!.id]) });
});
router.post("/rides", on, requireAuth, async (req, res) => {
  const body = z.object({ pickup: Place, dropoff: Place, seats: z.number().int().min(1).max(8).optional(), driver: z.string().min(8).max(80) }).strict().parse(req.body);
  const { ride } = await requestRide({ passengerId: req.actor!.id, market: await marketFor(req), pickup: body.pickup, dropoff: body.dropoff, seats: body.seats, driverProfileId: body.driver });
  res.status(201).json({ ride: await rideView(ride, req.actor!.id) });
});
router.get("/rides/mine", on, requireAuth, async (req, res) => {
  res.json({ ride: await myRide(req.actor!.id), jobs: await driverRideJobs(req.actor!.id) });
});
router.post("/rides/:id", on, requireAuth, async (req, res) => {
  const body = z.object({ action: z.enum(["FARE_YES", "FARE_NO", "CANCEL"]), fare: z.number().int().positive().optional() }).strict().parse(req.body);
  res.json({ ride: await rideView(await passengerRideAction({ userId: req.actor!.id, rideId: String(req.params.id), ...body }), req.actor!.id) });
});
router.post("/ride-jobs/:id", on, requireAuth, async (req, res) => {
  const body = z.object({ action: z.enum(RIDE_DRIVER_ACTIONS as [string, ...string[]]), fare: z.string().trim().min(1).max(20).optional() }).strict().parse(req.body);
  res.json({ ride: await rideView(await driverRideAction({ userId: req.actor!.id, rideId: String(req.params.id), action: body.action as (typeof RIDE_DRIVER_ACTIONS)[number], fare: body.fare }), req.actor!.id) });
});

export default router;
