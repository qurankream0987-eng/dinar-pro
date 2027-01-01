/**
 * Connect-04 — Real-Time Signed Merchant Inventory & Price Webhook Verifier.
 * Uses constant-time HMAC-SHA256 verification and ±5-minute replay-attack protection.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export const WEBHOOK_MAX_SKEW_MS = 5 * 60 * 1000;

export const InventoryWebhookEventSchema = z.object({
  eventId: z.string().min(4).max(80),
  partnerId: z.string().min(2).max(80),
  type: z.enum(["INVENTORY_UPDATED", "PRICE_UPDATED", "ITEM_UNAVAILABLE"]),
  listingExternalId: z.string().min(1).max(120),
  availableQuantity: z.number().int().min(0).max(1_000_000).optional(),
  unitPriceMinor: z.number().int().min(0).optional(),
  currencyCode: z.string().regex(/^[A-Z]{3}$/).optional(),
  occurredAt: z.string().min(10).max(40),
});
export type InventoryWebhookEvent = z.infer<typeof InventoryWebhookEventSchema>;

export function signInventoryWebhook(rawBody: string, timestampMs: number, secret: string): string {
  return createHmac("sha256", secret).update(`${timestampMs}.${rawBody}`, "utf8").digest("hex");
}

export function verifyInventoryWebhook(input: {
  rawBody: string;
  signatureHex: string;
  timestampMs: number;
  secret: string;
  nowMs?: number;
}): { ok: true; event: InventoryWebhookEvent } | { ok: false; reason: "EXPIRED_TIMESTAMP" | "INVALID_SIGNATURE" | "INVALID_PAYLOAD" } {
  const now = input.nowMs ?? Date.now();
  if (!Number.isFinite(input.timestampMs) || Math.abs(now - input.timestampMs) > WEBHOOK_MAX_SKEW_MS) {
    return { ok: false, reason: "EXPIRED_TIMESTAMP" };
  }
  const expected = signInventoryWebhook(input.rawBody, input.timestampMs, input.secret);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(input.signatureHex.trim(), "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "INVALID_SIGNATURE" };
  }
  try {
    const parsed = InventoryWebhookEventSchema.parse(JSON.parse(input.rawBody));
    return { ok: true, event: parsed };
  } catch {
    return { ok: false, reason: "INVALID_PAYLOAD" };
  }
}

// ─── Generic signed webhook (Connect PR-3, 2026-12-22) ───────────────────────────────────────────
// One signing scheme for every integration: HMAC-SHA256 over `${timestampMs}.${rawBody}` with the
// integration's own sealed secret, ±5 minutes. The event records a STATE only (an order status, a
// location, a quantity): there is no price, amount or currency field, so a webhook can never
// change money. Unknown fields are refused (strict), and every text field is bounded.
const ref = z.string().min(1).max(120).regex(/^[\x21-\x7e]+$/u);
export const ConnectWebhookEventSchema = z.discriminatedUnion("type", [
  z.object({ eventId: ref, type: z.literal("ORDER_STATUS_CHANGED"), orderRef: ref, status: z.enum(["RECEIVED", "ACCEPTED", "PREPARING", "READY", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]), occurredAt: z.string().datetime() }).strict(),
  z.object({ eventId: ref, type: z.literal("LOCATION_UPDATED"), orderRef: ref, latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), occurredAt: z.string().datetime() }).strict(),
  z.object({ eventId: ref, type: z.literal("INVENTORY_CHANGED"), itemRef: ref, availableQuantity: z.number().int().min(0).max(1_000_000), occurredAt: z.string().datetime() }).strict(),
  // Jassim's delivery standard (2026-12-31): a delivery company's status, by its own shipment reference.
  // Still a state only: no amount, no address, no phone.
  z.object({ eventId: ref, type: z.literal("DELIVERY_STATUS_CHANGED"), shipmentRef: ref, status: z.enum(["ACCEPTED", "PICKED_UP", "IN_TRANSIT", "DELIVERED", "DECLINED", "CANCELLED", "FAILED"]), reason: z.enum(["BUYER_UNAVAILABLE", "ADDRESS_UNREACHABLE", "ITEM_ISSUE", "CARRIER_UNABLE", "OTHER"]).optional(), occurredAt: z.string().datetime() }).strict(),
]);
export type ConnectWebhookEvent = z.infer<typeof ConnectWebhookEventSchema>;

export function verifyConnectWebhook(input: { rawBody: string; signatureHex: string; timestampMs: number; secret: string; nowMs?: number }):
  { ok: true; event: ConnectWebhookEvent } | { ok: false; reason: "EXPIRED_TIMESTAMP" | "INVALID_SIGNATURE" | "INVALID_PAYLOAD" } {
  const now = input.nowMs ?? Date.now();
  if (!Number.isFinite(input.timestampMs) || Math.abs(now - input.timestampMs) > WEBHOOK_MAX_SKEW_MS) return { ok: false, reason: "EXPIRED_TIMESTAMP" };
  const expected = Buffer.from(signInventoryWebhook(input.rawBody, input.timestampMs, input.secret), "utf8");
  const given = Buffer.from(input.signatureHex.trim(), "utf8");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, reason: "INVALID_SIGNATURE" };
  try {
    return { ok: true, event: ConnectWebhookEventSchema.parse(JSON.parse(input.rawBody)) };
  } catch {
    return { ok: false, reason: "INVALID_PAYLOAD" };
  }
}
