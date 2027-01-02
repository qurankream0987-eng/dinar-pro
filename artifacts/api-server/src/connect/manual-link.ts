/**
 * Jassim Connect PR-4 — the manual link, for a business with no system of its own.
 *
 *   SETUP: the owner of an approved API connector with no endpoint calls setupManualConnector. It
 *          records one write tool, `placeRequest` (operation protocol MANUAL), through the same
 *          importApiTools review as every other tool, and a VERIFICATION link. The owner authorizes
 *          the tool by its digest and grants CREATE as for any tool.
 *   VERIFY: the business opens the verification link and accepts it: that answer is the only thing
 *          that moves the binding AUTHORIZED → AUTHENTICATED → VERIFIED.
 *   REQUEST: a person's confirmed call of `placeRequest` (the existing confirmation card) creates one
 *          REQUEST row and its link instead of a network call. The link reaches the owner as a card
 *          in their own conversation with Jassim (no dashboard; owner decision 2026-12-22), and
 *          «اعرض الطلبات المفتوحة» lists the open ones again; no paid messaging provider is used.
 *   ANSWER: whoever holds the link, without an account, sees only that request (details, status,
 *          store name; never the requester's identity) and moves it along the fixed transitions, and
 *          may share a live location while it is OUT_FOR_DELIVERY. Each change is said in the
 *          requester's conversation. A closed or expired link answers 410; a link never reaches any
 *          other request.
 *
 * Nothing here creates an order, a payment or an approval, and nothing carries an amount.
 */
import { deliveryOfLink, linkAnswered } from "../lib/order-delivery";
import { announceConnectRequest } from "../lib/order-events";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { businessProfiles, connectIntegrations, connectManualRequests, connectPartners, conversations, db, messages } from "@workspace/db";
import { decryptConnectSecret, encryptConnectSecret } from "./network";
import { connectError } from "./provider-registry";
import { connectAudit, lockOwnedConnectIntegration, type ConnectMarket } from "./partners";
import { advanceBindingLifecycle, type BindingLifecycle } from "./binding";
import { isConnectKindHint, suggestKindHint, type ConnectKindHint } from "./capability-profile";
import type { ProposedTool } from "./api-connector";
import { HANDOVER_MAX_TRIES, handoverDigest, isJassimDriversPartner, jassimFieldsOf, marketOfPartner, nearestDriver, newHandoverCode, publicDetails, tellDriver, type JassimFields } from "./jassim-drivers";

export const MANUAL_LINK_TTL_MS = 24 * 60 * 60_000;
export const MANUAL_TOOL_NAME = "placeRequest";
/**
 * G4 (2026-12-22): the inputs a business with no system may receive. «details» is what the person asked,
 * in their words; the rest are the request's own facts (where from, where to, when, how many). Nothing
 * about who asked is ever part of a request.
 */
const PLACE = { type: "string", minLength: 1, maxLength: 120 } as const;
export const MANUAL_INPUT_SCHEMA = {
  type: "object",
  properties: {
    details: { type: "string", minLength: 1, maxLength: 500 },
    quantity: { type: "integer", minimum: 1, maximum: 99 },
    pickup: PLACE,
    dropoff: PLACE,
    time: { type: "string", minLength: 1, maxLength: 60 },
    partySize: { type: "integer", minimum: 1, maximum: 99 },
  },
  required: ["details"],
} as const;
export const MANUAL_BOOKING_TOOL_NAME = "bookRequest";
const MANUAL_FACTS = ["pickup", "dropoff", "time"] as const;

export const MANUAL_STATUSES = ["SENT", "ACCEPTED", "DECLINED", "PREPARING", "READY", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"] as const;
export type ManualStatus = (typeof MANUAL_STATUSES)[number];
const CLOSED: readonly ManualStatus[] = ["DECLINED", "DELIVERED", "CANCELLED"];
const NEXT: Record<ManualStatus, readonly ManualStatus[]> = {
  SENT: ["ACCEPTED", "DECLINED"],
  ACCEPTED: ["PREPARING", "READY", "OUT_FOR_DELIVERY", "CANCELLED"],
  PREPARING: ["READY", "OUT_FOR_DELIVERY", "CANCELLED"],
  READY: ["OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"],
  OUT_FOR_DELIVERY: ["DELIVERED", "CANCELLED"],
  DECLINED: [],
  DELIVERED: [],
  CANCELLED: [],
};
export const MANUAL_STATUS_TEXT: Record<ManualStatus, string> = {
  SENT: "أُرسل طلبك إلى النشاط",
  ACCEPTED: "قبل النشاط طلبك",
  DECLINED: "اعتذر النشاط عن طلبك",
  PREPARING: "النشاط يجهّز طلبك",
  READY: "طلبك جاهز",
  OUT_FOR_DELIVERY: "طلبك في الطريق إليك",
  DELIVERED: "سُلّم طلبك",
  CANCELLED: "أُلغي الطلب",
};

const digest = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
const linkPath = (token: string) => `/connect/manual/${token}`;
const gone = () => connectError(410, "LINK_GONE", "انتهى هذا الرابط");
const notFound = () => connectError(404, "NOT_FOUND", "الرابط غير موجود");
const TOKEN = /^[A-Za-z0-9_-]{43}$/u;

/** Kinds whose customers book (a ride, a table, an appointment) as well as, or instead of, order. */
const BOOKS: readonly ConnectKindHint[] = ["RIDE", "FOOD", "BOOKING", "SERVICE"];

/**
 * The tools a manual connector offers, by what the business does (G1 kind): every business takes a
 * request (CREATE); a ride, a restaurant, a booking or a service also takes a booking (BOOK). Each is
 * reviewed and authorized like any other tool; nothing runs before the owner authorizes and opens it.
 */
export function manualProposedTools(kind: ConnectKindHint = "OTHER"): ProposedTool[] {
  const operation = { protocol: "MANUAL", inputSchema: JSON.parse(JSON.stringify(MANUAL_INPUT_SCHEMA)) } as unknown as ProposedTool["operation"];
  return [
    { name: MANUAL_TOOL_NAME, capability: "CREATE", operation },
    ...(BOOKS.includes(kind) ? [{ name: MANUAL_BOOKING_TOOL_NAME, capability: "BOOK" as const, operation }] : []),
  ];
}

async function businessKindOf(integrationId: string): Promise<ConnectKindHint> {
  const [row] = await db
    .select({ prefs: businessProfiles.integrationPreferences, categoryKey: businessProfiles.categoryKey })
    .from(connectIntegrations)
    .innerJoin(connectPartners, eq(connectPartners.id, connectIntegrations.partnerId))
    .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
    .where(eq(connectIntegrations.id, integrationId));
  const stored = ((row?.prefs ?? {}) as { connectKindHint?: { kind?: unknown } }).connectKindHint?.kind;
  return isConnectKindHint(stored) ? stored : suggestKindHint([], row?.categoryKey);
}

async function insertRequest(tx: any, input: { integrationId: string; partnerId: string; purpose: "REQUEST" | "VERIFICATION"; requesterId: string | null; conversationId: string | null; details: Record<string, unknown> }) {
  const id = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  await tx.insert(connectManualRequests).values({
    id,
    integrationId: input.integrationId,
    partnerId: input.partnerId,
    requesterId: input.requesterId,
    conversationId: input.conversationId,
    purpose: input.purpose,
    details: input.details,
    linkSha256: digest(token),
    linkCiphertext: encryptConnectSecret(token, id),
    linkExpiresAt: new Date(now.getTime() + MANUAL_LINK_TTL_MS),
  });
  return { id, link: linkPath(token), expiresAt: new Date(now.getTime() + MANUAL_LINK_TTL_MS).toISOString() };
}

/** Owner: turns an approved API connector with no endpoint into a manual one (or issues a new verification link). */
export async function setupManualConnector(actorId: string, market: ConnectMarket, integrationId: string, importTools: (proposed: ProposedTool[]) => Promise<unknown>) {
  const [before] = await db.select().from(connectIntegrations).where(eq(connectIntegrations.id, integrationId));
  if (!before) throw connectError(404, "NOT_FOUND", "الموصل غير موجود");
  if (before.endpointUrl) throw connectError(409, "MANUAL_REQUIRES_NO_ENDPOINT", "الربط اليدوي لنشاط بلا نظام؛ هذا الموصل له عنوان API");
  await importTools(manualProposedTools(await businessKindOf(integrationId)));
  return db.transaction(async (tx) => {
    const { partnerId } = await lockOwnedConnectIntegration(tx, actorId, market, integrationId);
    const [row] = await tx.select().from(connectIntegrations).where(eq(connectIntegrations.id, integrationId)).for("update");
    if (row!.status !== "APPROVED" || row!.lifecycle === "REVOKED") throw connectError(409, "INTEGRATION_NOT_APPROVED", "الموصل غير معتمد حاليًا");
    // Earlier verification links stop working: only the newest one proves the business answers.
    await tx
      .update(connectManualRequests)
      .set({ status: "CANCELLED", closedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(connectManualRequests.integrationId, integrationId), eq(connectManualRequests.purpose, "VERIFICATION"), isNull(connectManualRequests.closedAt)));
    const lifecycle = await advanceBindingLifecycle(tx, integrationId, (row!.lifecycle as BindingLifecycle) === "SETUP_PENDING" ? "CREDENTIAL_SEALED" : "CREDENTIAL_ROTATED");
    const link = await insertRequest(tx, { integrationId, partnerId, purpose: "VERIFICATION", requesterId: null, conversationId: null, details: { details: "رابط تجربة: اقبله ليتفعّل الربط اليدوي" } });
    await connectAudit(tx, partnerId, actorId, "OWNER", "CONNECT_MANUAL_SETUP", { integrationId, requestId: link.id });
    return { integrationId, lifecycle, verificationLink: link.link, expiresAt: link.expiresAt };
  });
}

/**
 * The MANUAL branch of executeConnectOperation: a confirmed `placeRequest` creates one request and
 * its link. The conversation is kept only when it is the requester's own.
 */
export async function createManualRequest(integration: { id: string; partnerId: string }, args: Record<string, unknown>, context: { actorId?: string; conversationId?: string; capability?: string }) {
  if (!context.actorId) throw connectError(409, "MANUAL_REQUIRES_PERSON", "الطلب اليدوي يحتاج صاحب طلب");
  // Only the request's own facts, bounded; the schema was already checked against the reviewed tool.
  const facts: Record<string, unknown> = {};
  for (const key of MANUAL_FACTS) if (typeof args[key] === "string" && String(args[key]).trim()) facts[key] = String(args[key]).trim().slice(0, 120);
  if (typeof args.partySize === "number") facts.partySize = args.partySize;
  const details = {
    details: String(args.details ?? "").slice(0, 500),
    ...(typeof args.quantity === "number" ? { quantity: args.quantity } : {}),
    ...facts,
    ...(context.capability === "BOOK" ? { type: "BOOKING" } : {}),
  };
  let conversationId: string | null = null;
  if (context.conversationId) {
    const [own] = await db.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.id, context.conversationId), eq(conversations.ownerUserId, context.actorId)));
    conversationId = own?.id ?? null;
  }
  return db.transaction(async (tx) => {
    const link = await insertRequest(tx, { integrationId: integration.id, partnerId: integration.partnerId, purpose: "REQUEST", requesterId: context.actorId!, conversationId, details });
    await connectAudit(tx, integration.partnerId, context.actorId!, "CUSTOMER", "CONNECT_MANUAL_REQUEST_SENT", { integrationId: integration.id, requestId: link.id });
    if (conversationId) await say(tx, conversationId, link.id, "SENT");
    // G7: Jassim's own drivers: the link goes to the nearest available driver, closed by a handover code.
    if (isJassimDriversPartner(integration.partnerId)) {
      const marketId = await marketOfPartner(tx, integration.partnerId);
      const driver = marketId ? await nearestDriver(tx, { marketId, pickup: String((details as Record<string, unknown>).pickup ?? details.details), exclude: [context.actorId!] }) : null;
      if (!driver) throw connectError(409, "NO_DRIVER_AVAILABLE", "لا يوجد سائق متاح الآن");
      const code = newHandoverCode();
      const jassim: JassimFields = { driverId: driver.userId, handoverSha256: handoverDigest(code), tries: 0, declined: [] };
      await tx.update(connectManualRequests).set({ details: { ...details, _jassim: jassim } }).where(eq(connectManualRequests.id, link.id));
      await tellDriver(tx, { driverId: driver.userId, marketId: marketId!, requestId: link.id, link: link.link, expiresAt: link.expiresAt, details });
      if (conversationId)
        await tx.insert(messages).values({ id: randomUUID(), conversationId, senderId: null, actor: "ASSISTANT", body: `رمز التسليم: ${code}. أعطه للسائق عند الاستلام فقط؛ لا يُغلق الطلب بدونه.`, metadata: { kind: "CONNECT_HANDOVER_CODE", requestId: link.id } });
      return { requestId: link.id, status: "SENT" as const };
    }
    await tellOwner(tx, integration.partnerId, link, details);
    // The requester gets the request id and status only; the link belongs to the business.
    return { requestId: link.id, status: "SENT" as const };
  });
}

/** Where Jassim speaks to a business owner: their latest conversation in that market, or a new one. */
export async function ownerConversation(tx: any, input: { ownerId: string; marketId: string; title: string }): Promise<string> {
  const [latest] = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.ownerUserId, input.ownerId), eq(conversations.marketId, input.marketId), eq(conversations.kind, "AI")))
    .orderBy(desc(conversations.updatedAt))
    .limit(1);
  if (latest) return latest.id;
  const id = randomUUID();
  await tx.insert(conversations).values({ id, orderId: null, ownerUserId: input.ownerId, marketId: input.marketId, kind: "AI", title: input.title });
  return id;
}

/** The owner's card: in their latest conversation with Jassim in the business's market (one is opened if none). */
async function tellOwner(tx: any, partnerId: string, link: { id: string; link: string; expiresAt: string }, details: Record<string, unknown>) {
  const [owner] = await tx
    .select({ ownerUserId: businessProfiles.ownerUserId, marketId: connectPartners.marketId })
    .from(connectPartners)
    .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
    .where(eq(connectPartners.id, partnerId));
  if (!owner) return;
  const conversationId = await ownerConversation(tx, { ownerId: owner.ownerUserId, marketId: owner.marketId, title: "طلبات جاسم كونكت" });
  const quantity = typeof details.quantity === "number" ? ` × ${details.quantity}` : "";
  const facts = [
    details.pickup ? `من: ${details.pickup}` : "",
    details.dropoff ? `إلى: ${details.dropoff}` : "",
    details.time ? `الوقت: ${details.time}` : "",
    typeof details.partySize === "number" ? `العدد: ${details.partySize}` : "",
  ].filter(Boolean);
  await tx.insert(messages).values({
    id: randomUUID(),
    conversationId,
    senderId: null,
    body: `${details.type === "BOOKING" ? "حجز جديد" : "طلب جديد"} عبر الربط اليدوي: «${String(details.details ?? "").slice(0, 200)}»${quantity}${facts.length ? ` (${facts.join("، ")})` : ""}. أرسل هذا الرابط لنشاطك ليقبله ويحدّث حالته (صالح 24 ساعة): ${link.link}`,
    actor: "ASSISTANT",
    metadata: { kind: "CONNECT_MANUAL_REQUEST_LINK", requestId: link.id, link: link.link, expiresAt: link.expiresAt },
  });
}

async function say(tx: any, conversationId: string, requestId: string, status: ManualStatus) {
  await tx.insert(messages).values({ id: randomUUID(), conversationId, senderId: null, body: `${MANUAL_STATUS_TEXT[status]}.`, actor: "ASSISTANT", metadata: { kind: "CONNECT_MANUAL_REQUEST_STATUS", requestId, status } });
}

export async function byToken(tx: any, token: string, lock = false) {
  if (!TOKEN.test(token)) throw notFound();
  let query = tx.select().from(connectManualRequests).where(eq(connectManualRequests.linkSha256, digest(token)));
  if (lock) query = query.for("update");
  const [row] = await query;
  if (!row) throw notFound();
  if (row.closedAt || row.linkExpiresAt.getTime() <= Date.now()) throw gone();
  return row as typeof connectManualRequests.$inferSelect;
}

export async function storeOf(partnerId: string) {
  const [row] = await db.select({ name: businessProfiles.displayName }).from(connectPartners).innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId)).where(eq(connectPartners.id, partnerId));
  return (row?.name ?? "").slice(0, 120);
}

/** What the link shows: this request only, never who asked. */
export async function viewManualRequest(token: string) {
  const row = await byToken(db, token);
  // A delivery of a direct order: the address and numbers come with the acceptance, and the buyer's code ends it.
  const delivery = row.purpose === "REQUEST" ? await deliveryOfLink(row.id) : null;
  return {
    purpose: row.purpose,
    store: await storeOf(row.partnerId),
    details: publicDetails(row.details),
    status: row.status,
    next: NEXT[row.status as ManualStatus],
    // G7 only: the link of a Jassim driver asks for the handover code.
    ...(jassimFieldsOf(row.details) ? { handoverRequired: true as const } : {}),
    ...(delivery ? { handoverRequired: true as const, codeLength: 4, delivery: { pickup: delivery.view.pickup, dropoff: delivery.view.dropoff, collect: delivery.view.collect, payer: delivery.view.payer } } : {}),
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.linkExpiresAt.toISOString(),
  };
}

export const ManualStatusInput = z.object({ status: z.enum(MANUAL_STATUSES), handoverCode: z.string().regex(/^(?:\d{4}|\d{6})$/u).optional() }).strict();
export const ManualLocationInput = z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).strict();

function safeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length % 2 !== 0 || !/^[0-9a-f]+$/iu.test(a) || !/^[0-9a-f]+$/iu.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/** The business answers through the link. A verification link only accepts or declines. */
export async function answerManualRequest(token: string, raw: unknown) {
  const { status, handoverCode } = ManualStatusInput.parse(raw);
  // A direct order's delivery ends with the buyer's own code, which also closes this link.
  const own = await byToken(db, token);
  const delivery = own.purpose === "REQUEST" ? await deliveryOfLink(own.id) : null;
  if (delivery && status === "DELIVERED") {
    if (!NEXT[own.status as ManualStatus].includes("DELIVERED")) throw connectError(409, "STATUS_NOT_ALLOWED", "لا يمكن الانتقال إلى هذه الحالة الآن");
    if (!handoverCode) throw connectError(409, "HANDOVER_CODE_REQUIRED", "اطلب رمز التسليم من المشتري واكتبه");
    await linkAnswered(delivery.row, status, handoverCode);
    return { status, closed: true };
  }
  // G7: a Jassim driver closes only with the requester's handover code (a wrong try is kept).
  const tried = await db.transaction(async (tx) => {
    const row = await byToken(tx, token, true);
    const jassim = jassimFieldsOf(row.details);
    if (!jassim || status !== "DELIVERED" || !NEXT[row.status as ManualStatus].includes("DELIVERED")) return "SKIP" as const;
    if (jassim.tries >= HANDOVER_MAX_TRIES) return "LOCKED" as const;
    if (handoverCode && safeHexEqual(handoverDigest(handoverCode), jassim.handoverSha256)) return "OK" as const;
    if (!handoverCode) return "MISSING" as const;
    await tx.update(connectManualRequests).set({ details: { ...(row.details as object), _jassim: { ...jassim, tries: jassim.tries + 1 } }, updatedAt: new Date() }).where(eq(connectManualRequests.id, row.id));
    return "WRONG" as const;
  });
  if (tried === "MISSING") throw connectError(409, "HANDOVER_CODE_REQUIRED", "اطلب رمز التسليم من صاحب الطلب واكتبه");
  if (tried === "WRONG") throw connectError(409, "HANDOVER_CODE_WRONG", "رمز التسليم غير صحيح");
  if (tried === "LOCKED") throw connectError(409, "HANDOVER_LOCKED", "تجاوزت محاولات رمز التسليم؛ لم يُغلق الطلب");
  let answered: { id: string; requesterId: string | null } | undefined;
  const result = await db.transaction(async (tx) => {
    const row = await byToken(tx, token, true);
    const from = row.status as ManualStatus;
    const allowed = row.purpose === "VERIFICATION" ? (from === "SENT" ? ["ACCEPTED", "DECLINED"] : []) : NEXT[from];
    if (!allowed.includes(status)) throw connectError(409, "STATUS_NOT_ALLOWED", "لا يمكن الانتقال إلى هذه الحالة الآن");
    const now = new Date();
    const jassim = jassimFieldsOf(row.details);
    if (jassim && status === "DECLINED") {
      // G7: a declining driver passes the request to the next one; the requester keeps their code.
      const marketId = await marketOfPartner(tx, row.partnerId);
      const declined = [...jassim.declined, jassim.driverId];
      const facts = publicDetails(row.details);
      const next = marketId ? await nearestDriver(tx, { marketId, pickup: String(facts.pickup ?? facts.details), exclude: [...declined, row.requesterId ?? ""] }) : null;
      await tx.update(connectManualRequests).set({ status, updatedAt: now, closedAt: now }).where(eq(connectManualRequests.id, row.id));
      await connectAudit(tx, row.partnerId, null, "PROVIDER", "CONNECT_MANUAL_STATUS", { integrationId: row.integrationId, requestId: row.id, from, to: status });
      if (!next) {
        if (row.conversationId) await say(tx, row.conversationId, row.id, status);
        answered = { id: row.id, requesterId: row.requesterId };
        return { status, closed: true };
      }
      const link = await insertRequest(tx, { integrationId: row.integrationId, partnerId: row.partnerId, purpose: "REQUEST", requesterId: row.requesterId, conversationId: row.conversationId, details: { ...facts, _jassim: { ...jassim, driverId: next.userId, declined } } });
      await connectAudit(tx, row.partnerId, null, "PROVIDER", "CONNECT_MANUAL_REQUEST_SENT", { integrationId: row.integrationId, requestId: link.id, passedFrom: row.id });
      await tellDriver(tx, { driverId: next.userId, marketId: marketId!, requestId: link.id, link: link.link, expiresAt: link.expiresAt, details: facts });
      if (row.conversationId)
        await tx.insert(messages).values({ id: randomUUID(), conversationId: row.conversationId, senderId: null, actor: "ASSISTANT", body: "اعتذر السائق، فأرسلت طلبك إلى أقرب سائق متاح بعده. رمز التسليم نفسه.", metadata: { kind: "CONNECT_MANUAL_REQUEST_STATUS", requestId: link.id, status: "SENT" } });
      return { status, closed: true };
    }
    // A verification link is done once answered; a request closes on decline, delivery or cancel.
    const closes = row.purpose === "VERIFICATION" || CLOSED.includes(status);
    await tx
      .update(connectManualRequests)
      .set({ status, updatedAt: now, ...(closes ? { closedAt: now } : {}), ...(status !== "OUT_FOR_DELIVERY" ? { latitude: null, longitude: null, locationAt: null } : {}) })
      .where(eq(connectManualRequests.id, row.id));
    if (row.purpose === "VERIFICATION" && status === "ACCEPTED") {
      const [binding] = await tx.select().from(connectIntegrations).where(eq(connectIntegrations.id, row.integrationId)).for("update");
      if (binding?.lifecycle !== "AUTHORIZED") throw connectError(409, "BINDING_CHANGED", "تغيّر الموصل؛ اطلب رابط تجربة جديدًا");
      await advanceBindingLifecycle(tx, row.integrationId, "PROVIDER_ANSWERED");
      await advanceBindingLifecycle(tx, row.integrationId, "VERIFIED");
    }
    await connectAudit(tx, row.partnerId, null, "PROVIDER", "CONNECT_MANUAL_STATUS", { integrationId: row.integrationId, requestId: row.id, from, to: status });
    if (row.conversationId) await say(tx, row.conversationId, row.id, status);
    if (row.purpose === "REQUEST") answered = { id: row.id, requesterId: row.requesterId };
    return { status, closed: closes };
  });
  if (delivery) await linkAnswered(delivery.row, status);
  else if (answered) announceConnectRequest(answered, status);
  return result;
}

/** Latest position only, while the request is out for delivery; cleared when it closes. */
export async function shareManualLocation(token: string, raw: unknown) {
  const { latitude, longitude } = ManualLocationInput.parse(raw);
  return db.transaction(async (tx) => {
    const row = await byToken(tx, token, true);
    if (row.status !== "OUT_FOR_DELIVERY") throw connectError(409, "LOCATION_NOT_ALLOWED", "مشاركة الموقع متاحة أثناء التوصيل فقط");
    if (row.locationAt && Date.now() - row.locationAt.getTime() < 4_000) throw connectError(429, "RATE_LIMITED", "حدّث الموقع بعد ثوانٍ");
    const now = new Date();
    await tx.update(connectManualRequests).set({ latitude, longitude, locationAt: now, updatedAt: now }).where(eq(connectManualRequests.id, row.id));
    return { shared: true };
  });
}

/** The requester's view of their own request (404 for anyone else). */
export async function requesterManualRequest(actorId: string, requestId: string) {
  const [row] = await db.select().from(connectManualRequests).where(and(eq(connectManualRequests.id, requestId), eq(connectManualRequests.requesterId, actorId)));
  if (!row) throw connectError(404, "NOT_FOUND", "الطلب غير موجود");
  return {
    requestId: row.id,
    store: await storeOf(row.partnerId),
    details: publicDetails(row.details),
    status: row.status,
    statusText: MANUAL_STATUS_TEXT[row.status as ManualStatus],
    location: row.latitude === null || row.closedAt ? null : { latitude: row.latitude, longitude: row.longitude, at: row.locationAt!.toISOString() },
  };
}

/** The requester may cancel before the business has prepared anything. */
export async function cancelManualRequest(actorId: string, requestId: string) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(connectManualRequests).where(and(eq(connectManualRequests.id, requestId), eq(connectManualRequests.requesterId, actorId))).for("update");
    if (!row) throw connectError(404, "NOT_FOUND", "الطلب غير موجود");
    if (!["SENT", "ACCEPTED"].includes(row.status) || row.closedAt) throw connectError(409, "STATUS_NOT_ALLOWED", "لا يمكن إلغاء الطلب الآن");
    const now = new Date();
    await tx.update(connectManualRequests).set({ status: "CANCELLED", closedAt: now, updatedAt: now, latitude: null, longitude: null, locationAt: null }).where(eq(connectManualRequests.id, row.id));
    await connectAudit(tx, row.partnerId, actorId, "CUSTOMER", "CONNECT_MANUAL_STATUS", { integrationId: row.integrationId, requestId: row.id, from: row.status, to: "CANCELLED" });
    if (row.conversationId) await say(tx, row.conversationId, row.id, "CANCELLED");
    return { status: "CANCELLED" as const };
  });
}

/** Owner (chat card «اعرض الطلبات المفتوحة»): their open requests, with the links to forward to the business. */
export async function ownerManualRequests(partnerId: string) {
  const rows = await db
    .select()
    .from(connectManualRequests)
    .where(and(eq(connectManualRequests.partnerId, partnerId), eq(connectManualRequests.purpose, "REQUEST")))
    .orderBy(desc(connectManualRequests.createdAt))
    .limit(50);
  const now = Date.now();
  return rows.map((row) => {
    const open = !row.closedAt && row.linkExpiresAt.getTime() > now;
    return { requestId: row.id, purpose: row.purpose, details: publicDetails(row.details), status: row.status, open, link: open ? linkPath(decryptConnectSecret(row.linkCiphertext, row.id)) : null, expiresAt: row.linkExpiresAt.toISOString() };
  });
}
