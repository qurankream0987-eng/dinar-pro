/**
 * Services request board (batch 1). A member posts what they need («أحتاج سباك في خلدا»):
 * a service category, title, details, place and an optional budget. Members of the same market
 * see open requests (never the requester's identity or phone) and a provider answers once with a
 * message and an optional price. Only the requester sees every response; a provider sees only
 * their own. No order, payment or assignment comes from the board. Strangers get 404.
 */
import { randomUUID } from "node:crypto";
import { and, count, desc, eq, gt, inArray } from "drizzle-orm";
import { db, serviceRequestResponses, serviceRequests, users } from "@workspace/db";
import { parseListingPriceMinor } from "./listing-management";
import { formatMinorAmount } from "./offer-metadata";
import { resolveMarketplaceCategory } from "./marketplace-categories";

type Market = { id: string; currencyCode: string; minorUnitScale: number };

const REQUEST_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });
const notFound = () => fail(404, "طلب الخدمة غير موجود", "SERVICE_REQUEST_NOT_FOUND");
const isOpen = (row: { status: string; expiresAt: Date }, now: Date) => row.status === "OPEN" && row.expiresAt.getTime() > now.getTime();

function money(amount: string | null | undefined, currencyCode: string): number | null {
  if (amount === null || amount === undefined || amount === "") return null;
  let minor: number;
  try {
    minor = parseListingPriceMinor(amount, currencyCode);
  } catch {
    throw fail(400, "المبلغ غير صالح لعملة السوق.", "SERVICE_PRICE_INVALID");
  }
  if (!Number.isSafeInteger(minor) || minor < 1) throw fail(400, "المبلغ غير صالح لعملة السوق.", "SERVICE_PRICE_INVALID");
  return minor;
}

function requestView(row: typeof serviceRequests.$inferSelect, now: Date, extra: { responses: number; mine: boolean; responded?: boolean }) {
  return {
    id: row.id,
    categoryId: row.categoryId,
    title: row.title,
    details: row.details,
    city: row.city,
    area: row.area,
    budget: row.budgetMinor === null ? null : formatMinorAmount(row.budgetMinor, row.minorUnitScale),
    currencyCode: row.currencyCode,
    status: isOpen(row, now) ? ("OPEN" as const) : row.status === "OPEN" ? ("EXPIRED" as const) : ("CLOSED" as const),
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    responses: extra.responses,
    mine: extra.mine,
    ...(extra.responded !== undefined ? { responded: extra.responded } : {}),
  };
}

export async function createServiceRequest(input: { requesterId: string; market: Market; categoryId: string; title: string; details: string; city?: string | null; area?: string | null; budget?: string | null; now?: Date }) {
  const now = input.now ?? new Date();
  const category = await resolveMarketplaceCategory(input.categoryId, undefined);
  if (!category || category.resourceType === "PRODUCT") throw fail(400, "اختر تصنيف خدمة صالحًا.", "SERVICE_CATEGORY_INVALID");
  const [row] = await db
    .insert(serviceRequests)
    .values({
      id: randomUUID(),
      requesterId: input.requesterId,
      marketId: input.market.id,
      categoryId: category.id,
      title: input.title,
      details: input.details,
      city: input.city?.trim() || null,
      area: input.area?.trim() || null,
      currencyCode: input.market.currencyCode,
      minorUnitScale: input.market.minorUnitScale,
      budgetMinor: money(input.budget, input.market.currencyCode),
      status: "OPEN",
      expiresAt: new Date(now.getTime() + REQUEST_DAYS * DAY_MS),
    })
    .returning();
  return requestView(row!, now, { responses: 0, mine: true });
}

/** Open requests in the market, newest first, optionally one category. */
export async function serviceBoard(input: { viewerId: string; market: Market; categoryId?: string; now?: Date }) {
  const now = input.now ?? new Date();
  const rows = await db
    .select()
    .from(serviceRequests)
    .where(and(eq(serviceRequests.marketId, input.market.id), eq(serviceRequests.status, "OPEN"), gt(serviceRequests.expiresAt, now), ...(input.categoryId ? [eq(serviceRequests.categoryId, input.categoryId)] : [])))
    .orderBy(desc(serviceRequests.createdAt))
    .limit(30);
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const [counts, mine] = await Promise.all([
    db.select({ requestId: serviceRequestResponses.requestId, total: count() }).from(serviceRequestResponses).where(inArray(serviceRequestResponses.requestId, ids)).groupBy(serviceRequestResponses.requestId),
    db.select({ requestId: serviceRequestResponses.requestId }).from(serviceRequestResponses).where(and(inArray(serviceRequestResponses.requestId, ids), eq(serviceRequestResponses.providerId, input.viewerId))),
  ]);
  const countBy = new Map(counts.map((row) => [row.requestId, Number(row.total)]));
  const answered = new Set(mine.map((row) => row.requestId));
  return rows.map((row) => requestView(row, now, { responses: countBy.get(row.id) ?? 0, mine: row.requesterId === input.viewerId, responded: answered.has(row.id) }));
}

export async function respondToServiceRequest(input: { requestId: string; providerId: string; market: Market; message: string; price?: string | null; now?: Date }) {
  const now = input.now ?? new Date();
  const [row] = await db.select().from(serviceRequests).where(and(eq(serviceRequests.id, input.requestId), eq(serviceRequests.marketId, input.market.id)));
  if (!row) throw notFound();
  if (row.requesterId === input.providerId) throw fail(409, "هذا طلبك أنت؛ لا يمكنك الرد عليه.", "SERVICE_OWN_REQUEST");
  if (!isOpen(row, now)) throw fail(409, "هذا الطلب مغلق أو منتهٍ؛ لا يقبل ردودًا جديدة.", "SERVICE_REQUEST_CLOSED");
  const inserted = await db
    .insert(serviceRequestResponses)
    .values({ id: randomUUID(), requestId: row.id, providerId: input.providerId, message: input.message, priceMinor: money(input.price, row.currencyCode) })
    .onConflictDoNothing()
    .returning();
  if (!inserted.length) throw fail(409, "رددت على هذا الطلب من قبل.", "SERVICE_ALREADY_RESPONDED");
  return { requestId: row.id, message: inserted[0]!.message, price: inserted[0]!.priceMinor === null ? null : formatMinorAmount(inserted[0]!.priceMinor, row.minorUnitScale), createdAt: inserted[0]!.createdAt.toISOString() };
}

/** Every response, for the requester only. */
export async function serviceRequestResponsesFor(input: { requestId: string; requesterId: string; now?: Date }) {
  const now = input.now ?? new Date();
  const [row] = await db.select().from(serviceRequests).where(and(eq(serviceRequests.id, input.requestId), eq(serviceRequests.requesterId, input.requesterId)));
  if (!row) throw notFound();
  const responses = await db
    .select({ response: serviceRequestResponses, providerName: users.displayName })
    .from(serviceRequestResponses)
    .innerJoin(users, eq(users.id, serviceRequestResponses.providerId))
    .where(eq(serviceRequestResponses.requestId, row.id))
    .orderBy(serviceRequestResponses.createdAt);
  return {
    ...requestView(row, now, { responses: responses.length, mine: true }),
    replies: responses.map(({ response, providerName }) => ({
      providerName,
      message: response.message,
      price: response.priceMinor === null ? null : formatMinorAmount(response.priceMinor, row.minorUnitScale),
      createdAt: response.createdAt.toISOString(),
    })),
  };
}

export async function myServiceRequests(requesterId: string, market: Market, now = new Date()) {
  const rows = await db.select().from(serviceRequests).where(and(eq(serviceRequests.requesterId, requesterId), eq(serviceRequests.marketId, market.id))).orderBy(desc(serviceRequests.createdAt)).limit(20);
  if (!rows.length) return [];
  const counts = await db.select({ requestId: serviceRequestResponses.requestId, total: count() }).from(serviceRequestResponses).where(inArray(serviceRequestResponses.requestId, rows.map((row) => row.id))).groupBy(serviceRequestResponses.requestId);
  const countBy = new Map(counts.map((row) => [row.requestId, Number(row.total)]));
  return rows.map((row) => requestView(row, now, { responses: countBy.get(row.id) ?? 0, mine: true }));
}

export async function closeServiceRequest(requesterId: string, requestId: string, now = new Date()) {
  const updated = await db.update(serviceRequests).set({ status: "CLOSED", updatedAt: now }).where(and(eq(serviceRequests.id, requestId), eq(serviceRequests.requesterId, requesterId))).returning();
  if (!updated.length) throw notFound();
  return requestView(updated[0]!, now, { responses: 0, mine: true });
}

/**
 * The requester chooses one provider who answered (`place` is 1-based in the answers' order);
 * choosing closes the request. With `shareContact`, the requester also shares their own phone
 * with that provider only: the explicit consent the phone rule needs. Nothing else is shared.
 */
export async function chooseServiceProvider(input: { requestId: string; requesterId: string; place: number; shareContact?: boolean; now?: Date }) {
  const now = input.now ?? new Date();
  const [row] = await db.select().from(serviceRequests).where(and(eq(serviceRequests.id, input.requestId), eq(serviceRequests.requesterId, input.requesterId)));
  if (!row) throw notFound();
  const answers = await db.select().from(serviceRequestResponses).where(eq(serviceRequestResponses.requestId, row.id)).orderBy(serviceRequestResponses.createdAt);
  const chosen = answers[input.place - 1];
  if (!chosen) throw fail(404, "لا يوجد رد بهذا الرقم على طلبك.", "SERVICE_RESPONSE_NOT_FOUND");
  if (row.selectedProviderId && row.selectedProviderId !== chosen.providerId) throw fail(409, "اخترت مقدم خدمة آخر لهذا الطلب من قبل.", "SERVICE_ALREADY_CHOSEN");
  const [updated] = await db
    .update(serviceRequests)
    .set({ status: "CLOSED", selectedProviderId: chosen.providerId, ...(input.shareContact ? { contactSharedAt: row.contactSharedAt ?? now } : {}), updatedAt: now })
    .where(eq(serviceRequests.id, row.id))
    .returning();
  const [provider] = await db.select({ displayName: users.displayName }).from(users).where(eq(users.id, chosen.providerId));
  return { request: requestView(updated!, now, { responses: answers.length, mine: true }), providerName: provider?.displayName ?? "", contactShared: updated!.contactSharedAt !== null };
}

/** A provider's own answers, with whether they were chosen and the requester's phone if shared with them. */
export async function myServiceResponses(providerId: string, market: Market, now = new Date()) {
  const rows = await db
    .select({ request: serviceRequests, response: serviceRequestResponses, phone: users.phoneNumber, phoneCountry: users.phoneCountryCode })
    .from(serviceRequestResponses)
    .innerJoin(serviceRequests, eq(serviceRequests.id, serviceRequestResponses.requestId))
    .innerJoin(users, eq(users.id, serviceRequests.requesterId))
    .where(and(eq(serviceRequestResponses.providerId, providerId), eq(serviceRequests.marketId, market.id)))
    .orderBy(desc(serviceRequestResponses.createdAt))
    .limit(20);
  return rows.map(({ request, response, phone, phoneCountry }) => {
    const chosen = request.selectedProviderId === providerId;
    return {
      ...requestView(request, now, { responses: 0, mine: false, responded: true }),
      myMessage: response.message,
      chosen,
      requesterPhone: chosen && request.contactSharedAt ? `${phoneCountry}${phone.replace(/^0/, "")}` : null,
    };
  });
}
