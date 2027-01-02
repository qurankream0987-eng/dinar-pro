/**
 * Jassim Connect PR-3 — the signed webhook of any integration.
 *
 *   POST /api/connect/integrations/:id/webhooks
 *   x-dinar-timestamp: <ms>   x-dinar-signature: hex(HMAC-SHA256(secret, `${ms}.${rawBody}`))
 *
 * The raw bytes reach this handler unparsed (app.ts, before the JSON parser). Order of checks:
 * Connect enabled → integration exists, approved, not revoked, has a sealed signing secret (else
 * 404, the same answer as an unknown id) → timestamp ±5 minutes and signature (401) → strict event
 * schema (422) → owner's Connect access (403 while paused) → one record per event id: a replay of
 * the same event is acknowledged and changes nothing; the same id with other content is a conflict.
 *
 * The event is a recorded state, never an action: it creates no order, payment or approval and
 * carries no amount. Its text is provider data, shown to the owner as data.
 */
import { noteOpsSignal } from "../lib/ops-watch";
import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { businessProfiles, connectAuditEvents, connectIntegrations, connectPartners, db } from "@workspace/db";
import { connectAccess, connectEnabled } from "./access-gate";
import { webhookSigningSecret } from "./credential-vault";
import { verifyConnectWebhook } from "./inventory-webhook";
import { consumeRateLimit } from "../lib/auth-rate-limiter";
import { logger } from "../lib/logger";
import { applyDeliveryWebhook, deliveryWebhookStatusOn } from "../lib/order-delivery";

export const CONNECT_WEBHOOK_PATH = /^\/api\/connect\/integrations\/[A-Za-z0-9-]{1,80}\/webhooks$/u;
export const WEBHOOK_EVENT_ACTION = "CONNECT_WEBHOOK_EVENT";
type Answer = { status: number; body: Record<string, unknown> };
const notFound: Answer = { status: 404, body: { error: "Not found" } };

export async function receiveConnectWebhook(integrationId: string, raw: Buffer, headers: Record<string, string | string[] | undefined>, nowMs = Date.now()): Promise<Answer> {
  if (!connectEnabled() || !/^[A-Za-z0-9-]{1,80}$/u.test(integrationId)) return notFound;
  // 120 deliveries a minute per integration id, known or not, before any secret is decrypted.
  if (await consumeRateLimit([{ scope: "connect-webhook", value: integrationId }], 60, 120)) return { status: 429, body: { error: "طلبات كثيرة؛ حاول لاحقًا.", code: "RATE_LIMITED" } };
  const [row] = await db
    .select({ id: connectIntegrations.id, partnerId: connectIntegrations.partnerId, status: connectIntegrations.status, lifecycle: connectIntegrations.lifecycle, marketId: connectPartners.marketId, ownerUserId: businessProfiles.ownerUserId })
    .from(connectIntegrations)
    .innerJoin(connectPartners, eq(connectPartners.id, connectIntegrations.partnerId))
    .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
    .where(eq(connectIntegrations.id, integrationId));
  if (!row || row.status !== "APPROVED" || row.lifecycle === "REVOKED") return notFound;
  const secret = await webhookSigningSecret(row.id);
  if (!secret) return notFound;
  const header = (name: string) => { const value = headers[name]; return typeof value === "string" ? value : ""; };
  const timestamp = header("x-dinar-timestamp");
  const verified = verifyConnectWebhook({ rawBody: raw.toString("utf8"), signatureHex: header("x-dinar-signature"), timestampMs: /^\d{1,16}$/u.test(timestamp) ? Number(timestamp) : Number.NaN, secret, nowMs });
  if (!verified.ok) {
    if (verified.reason === "INVALID_PAYLOAD") return { status: 422, body: { error: "حدث غير صالح", code: "INVALID_PAYLOAD" } };
    noteOpsSignal("WEBHOOK_REFUSED");
    return { status: 401, body: { error: "توقيع غير صالح أو منتهي", code: verified.reason } };
  }
  // Paused (trial over, no Go/Pro): nothing is recorded; the provider may retry after a subscription.
  if (!(await connectAccess(row.ownerUserId, { id: row.marketId })).allowed) return { status: 403, body: { error: "الربط موقوف لهذا النشاط", code: "CONNECT_PAUSED" } };
  const event = verified.event;
  const payloadDigest = createHash("sha256").update(JSON.stringify(event)).digest("hex");
  // One row per (integration, event id): the id is derived from both, so a replay cannot insert twice.
  const id = createHash("sha256").update(`connect-webhook:${row.id}:${event.eventId}`).digest("hex");
  const inserted = await db
    .insert(connectAuditEvents)
    .values({ id, partnerId: row.partnerId, actorId: null, actorKind: "PROVIDER", action: WEBHOOK_EVENT_ACTION, details: { integrationId: row.id, event, payloadDigest }, requestDigest: payloadDigest })
    .onConflictDoNothing({ target: connectAuditEvents.id })
    .returning({ id: connectAuditEvents.id });
  if (inserted.length) {
    // A delivery company's word moves its delivery forward (delivery standard, behind its own flag). The
    // answer to the company never depends on it: the event is already recorded.
    if (deliveryWebhookStatusOn() && (event.type === "DELIVERY_STATUS_CHANGED" || event.type === "ORDER_STATUS_CHANGED"))
      await applyDeliveryWebhook(row.id, event, nowMs).catch((error: unknown) => logger.warn({ event: "delivery_webhook_not_applied", integrationId: row.id, code: (error as { code?: string }).code }, "a delivery company's status was recorded but not applied"));
    return { status: 200, body: { received: true, duplicate: false } };
  }
  const [existing] = await db.select({ requestDigest: connectAuditEvents.requestDigest }).from(connectAuditEvents).where(eq(connectAuditEvents.id, id));
  if (existing?.requestDigest !== payloadDigest) return { status: 409, body: { error: "معرّف الحدث مستعمل بمحتوى مختلف", code: "EVENT_ID_REUSED" } };
  return { status: 200, body: { received: true, duplicate: true } };
}

/** The owner's view of the latest states their system reported (data, not instructions). */
export async function latestWebhookEvents(partnerId: string, integrationId: string, limit = 50) {
  const rows = await db
    .select({ details: connectAuditEvents.details, createdAt: connectAuditEvents.createdAt })
    .from(connectAuditEvents)
    .where(and(eq(connectAuditEvents.partnerId, partnerId), eq(connectAuditEvents.action, WEBHOOK_EVENT_ACTION), sql`${connectAuditEvents.details}->>'integrationId' = ${integrationId}`))
    .orderBy(desc(connectAuditEvents.createdAt))
    .limit(limit);
  return rows.map((row) => ({ event: (row.details as { event: unknown }).event, receivedAt: row.createdAt.toISOString(), source: "PROVIDER", trusted: false }));
}
