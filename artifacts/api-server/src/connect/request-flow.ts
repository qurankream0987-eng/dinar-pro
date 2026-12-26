/**
 * Jassim Connect G3 (2026-12-22): one request path for any connected business, whatever it does.
 *
 *   G2 card → «اطلب من <النشاط>: <الطلب>» → the business's own quote (a READ tool, if it opened one)
 *   → a confirmation card for its order/booking tool (the existing Stage 3 confirmation: nothing is sent
 *   before the person confirms) → the business's receipt (confirmToolCall) → «وين طلبي» tracking card.
 *
 *   - Arguments are filled by fixed code from the inputs the person said (G2 slots) and the argument
 *     names of the owner-reviewed schema; a required argument that cannot be filled is asked for, never
 *     guessed. The model fills nothing here.
 *   - The quote is the business's own data (untrusted, labelled as from the business); no price is
 *     computed by Jassim.
 *   - Tracking reads the business's state live and stores nothing: a manual-link request shows its
 *     status and the location the business shared; a TRACK tool is read with arguments from the request.
 *   - Every call goes through callConnectTool / confirmToolCall, so the binding law (approval, verified
 *     binding, granted capability, customer opening, live mode, rate limit) decides as before.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { connectActionConfirmations, connectIntegrations, connectManualRequests, connectPartners, connectTools, db } from "@workspace/db";
import { callConnectTool, type ToolCallResult } from "./api-connector";
import { capabilityMutates, type ConnectCapability } from "./binding";
import { marketCapabilityProfiles, slotOf, SLOT_LABELS, type ConnectSlot } from "./capability-profile";
import { connectIntentOf, serviceIntentOf, type ConnectIntent } from "./intent-router";
import { MANUAL_STATUS_TEXT, type ManualStatus } from "./manual-link";
import type { ConnectNetwork } from "./network";
import { flattenSchema } from "./schema-shape";
import type { ConnectMarket } from "./partners";

type Schema = { type?: string; properties?: Record<string, { type?: string; enum?: unknown[] }>; required?: string[] };
type CustomerTool = { id: string; integrationId: string; name: string; capability: ConnectCapability; schema: Schema };

/** Tools of one partner a customer may use now: approved + verified binding, granted, authorized, opened. */
export async function customerToolsOf(partnerId: string): Promise<CustomerTool[]> {
  const integrations = await db
    .select({ id: connectIntegrations.id, granted: connectIntegrations.grantedCapabilities })
    .from(connectIntegrations)
    .innerJoin(connectPartners, eq(connectPartners.id, connectIntegrations.partnerId))
    .where(and(eq(connectIntegrations.partnerId, partnerId), eq(connectPartners.status, "APPROVED"), eq(connectIntegrations.status, "APPROVED"), eq(connectIntegrations.lifecycle, "VERIFIED")));
  if (!integrations.length) return [];
  const granted = new Map(integrations.map((row) => [row.id, new Set((row.granted as string[] | null) ?? [])]));
  const tools = await db
    .select()
    .from(connectTools)
    .where(and(inArray(connectTools.integrationId, integrations.map((row) => row.id)), eq(connectTools.status, "AUTHORIZED")));
  return tools
    .filter((tool) => granted.get(tool.integrationId)?.has(tool.capability) && (tool.access === "READ" ? tool.publicRead : tool.customerWrite))
    .map((tool) => ({ id: tool.id, integrationId: tool.integrationId, name: tool.name, capability: tool.capability as ConnectCapability, schema: ((tool.operation as { inputSchema?: Schema } | null)?.inputSchema ?? {}) as Schema }));
}

/**
 * Pure: the tool's arguments from what the person said. Each argument name maps to a generic slot
 * (G1); DETAILS takes the whole request. Numbers are typed by the reviewed schema. Required arguments
 * with no value are returned as missing, with the slot to ask for.
 */
export function argumentsFor(schema: Schema, slots: Partial<Record<ConnectSlot, string>>, requestText: string, known: Record<string, unknown> = {}) {
  const args: Record<string, unknown> = {};
  const missing: { argument: string; slot: ConnectSlot | null }[] = [];
  for (const [name, spec] of Object.entries(schema.properties ?? {})) {
    if (known[name] !== undefined) {
      args[name] = known[name];
      continue;
    }
    const slot = slotOf(name);
    const raw = slot === "DETAILS" ? requestText.slice(0, 500) : slot ? slots[slot] : undefined;
    if (raw === undefined || raw === "") continue;
    if (spec?.type === "integer" || spec?.type === "number") {
      const value = Number(raw);
      if (Number.isFinite(value) && (spec.type === "number" || Number.isInteger(value))) args[name] = value;
    } else if (spec?.type === "string" || !spec?.type) {
      if (!spec?.enum || spec.enum.includes(raw)) args[name] = raw;
    }
  }
  for (const name of schema.required ?? []) if (args[name] === undefined) missing.push({ argument: name, slot: slotOf(name) });
  return { args, missing };
}

const ORDER_PREFERENCE: Record<ConnectIntent["kind"], ConnectCapability[]> = {
  RIDE: ["BOOK", "CREATE", "SCHEDULE"],
  DELIVERY: ["CREATE", "BOOK", "SCHEDULE"],
  FOOD: ["CREATE", "BOOK"],
  BOOKING: ["BOOK", "SCHEDULE", "CREATE"],
  SERVICE: ["BOOK", "SCHEDULE", "CREATE"],
};

export type ConnectRequestOutcome =
  | { status: "NOT_A_REQUEST" }
  | { status: "UNKNOWN_BUSINESS"; businessName: string }
  | { status: "NOT_OFFERED"; businessName: string }
  | { status: "MISSING"; businessName: string; missing: { argument: string; label: string }[] }
  | { status: "AWAITING_CONFIRMATION"; businessName: string; quote: unknown | null; call: Extract<ToolCallResult, { status: "CONFIRMATION_REQUIRED" }> }
  | { status: "REFUSED"; businessName: string; refusal: string };

/** «اطلب من <name>: <request>» — the business by its exact display name in the person's market. */
export function parseRequestFrom(message: string): { businessName: string; request: string } | undefined {
  const match = /^\s*(?:جاسم\s+)?اطلب\s+من\s+(.{1,80}?)\s*[:：]\s*(.{2,500})$/u.exec(message.trim());
  return match ? { businessName: match[1]!.trim(), request: match[2]!.trim() } : undefined;
}

export async function startConnectRequest(input: { actorId: string; market: ConnectMarket; businessName: string; request: string; network?: ConnectNetwork; live?: boolean }): Promise<ConnectRequestOutcome> {
  // A service is read only here, where the person named the business (G5).
  const intent = connectIntentOf(input.request) ?? serviceIntentOf(input.request);
  if (!intent) return { status: "NOT_A_REQUEST" };
  const profile = (await marketCapabilityProfiles(input.market.id, 200, "CUSTOMER")).find((item) => item.businessName === input.businessName);
  if (!profile) return { status: "UNKNOWN_BUSINESS", businessName: input.businessName };
  const tools = await customerToolsOf(profile.partnerId);
  const write = ORDER_PREFERENCE[intent.kind].map((capability) => tools.find((tool) => tool.capability === capability)).find(Boolean);
  if (!write) return { status: "NOT_OFFERED", businessName: profile.businessName };
  const shape = flattenSchema(write.schema);
  const filled = argumentsFor(shape.schema, intent.slots, input.request);
  if (filled.missing.length)
    return { status: "MISSING", businessName: profile.businessName, missing: filled.missing.map((item) => ({ argument: item.argument, label: item.slot ? SLOT_LABELS[item.slot] : item.argument })) };
  // The business's own quote, when it opened a read whose required arguments are all known now.
  let quote: unknown | null = null;
  const reader = tools.find((tool) => tool.capability === "READ" && tool.integrationId === write.integrationId);
  if (reader) {
    const asked = flattenSchema(reader.schema);
    const read = argumentsFor(asked.schema, intent.slots, input.request, filled.args);
    if (!read.missing.length) {
      const result = await callConnectTool({ actorId: input.actorId, market: input.market, integrationId: reader.integrationId, toolName: reader.name, arguments: asked.nest(read.args), network: input.network, live: input.live }).catch(() => null);
      if (result?.status === "EXECUTED" && result.access === "READ") quote = result.result.data;
    }
  }
  const call = await callConnectTool({ actorId: input.actorId, market: input.market, integrationId: write.integrationId, toolName: write.name, arguments: shape.nest(filled.args), network: input.network, live: input.live });
  if (call.status === "CONFIRMATION_REQUIRED") return { status: "AWAITING_CONFIRMATION", businessName: profile.businessName, quote, call };
  // A write never executes here: anything else is a refusal by the binding law.
  return { status: "REFUSED", businessName: profile.businessName, refusal: call.status === "REFUSED" ? call.refusal : "UNEXPECTED" };
}

/** A provider value shown as the business's own words, bounded and flattened; never instructions. */
export function quoteLine(data: unknown): string | null {
  if (data === null || data === undefined) return null;
  const pick = (value: unknown): string | null => {
    if (typeof value === "string" || typeof value === "number") return String(value).slice(0, 60);
    return null;
  };
  if (typeof data !== "object") return pick(data);
  const record = data as Record<string, unknown>;
  const price = pick(record.price ?? record.amount ?? record.total ?? record.fare);
  const currency = pick(record.currency ?? record.currencyCode);
  const eta = pick(record.eta ?? record.etaMinutes ?? record.duration);
  const parts = [price ? `السعر ${price}${currency ? ` ${currency}` : ""}` : null, eta ? `المدة ${eta}` : null].filter(Boolean);
  return parts.length ? parts.join("، ") : null;
}

export type TrackingEntry = { kind: "MANUAL"; store: string; statusText: string; location: { latitude: number; longitude: number } | null; at: string } | { kind: "TOOL"; store: string; tool: string; state: string; at: string };

/**
 * «وين طلبي»: the person's latest Connect requests, read live. Nothing about the position is stored
 * here; a manual-link location is what the business shared while out for delivery.
 */
export async function connectTracking(input: { actorId: string; market: ConnectMarket; network?: ConnectNetwork; live?: boolean }): Promise<TrackingEntry[]> {
  const entries: TrackingEntry[] = [];
  const manual = await db
    .select()
    .from(connectManualRequests)
    .where(eq(connectManualRequests.requesterId, input.actorId))
    .orderBy(desc(connectManualRequests.createdAt))
    .limit(3);
  const stores = new Map<string, string>();
  const storeOf = async (partnerId: string) => {
    if (!stores.has(partnerId)) {
      const profile = (await marketCapabilityProfiles(input.market.id, 200, "CUSTOMER")).find((item) => item.partnerId === partnerId);
      stores.set(partnerId, profile?.businessName ?? "النشاط");
    }
    return stores.get(partnerId)!;
  };
  for (const row of manual)
    entries.push({
      kind: "MANUAL",
      store: await storeOf(row.partnerId),
      statusText: MANUAL_STATUS_TEXT[row.status as ManualStatus] ?? row.status,
      location: row.latitude === null || row.closedAt ? null : { latitude: row.latitude!, longitude: row.longitude! },
      at: (row.updatedAt ?? row.createdAt).toISOString(),
    });
  // Requests sent through a business's own system: its TRACK tool, read with the request's own arguments.
  const done = await db
    .select({ integrationId: connectActionConfirmations.integrationId, arguments: connectActionConfirmations.arguments, consumedAt: connectActionConfirmations.consumedAt, partnerId: connectIntegrations.partnerId, toolCapability: connectTools.capability, operation: connectTools.operation })
    .from(connectActionConfirmations)
    .innerJoin(connectIntegrations, eq(connectIntegrations.id, connectActionConfirmations.integrationId))
    .innerJoin(connectTools, eq(connectTools.id, connectActionConfirmations.toolId))
    .where(and(eq(connectActionConfirmations.actorId, input.actorId), eq(connectActionConfirmations.status, "SUCCEEDED")))
    .orderBy(desc(connectActionConfirmations.consumedAt))
    .limit(3);
  for (const row of done) {
    if (!capabilityMutates(row.toolCapability)) continue;
    const tracker = (await customerToolsOf(row.partnerId)).find((tool) => tool.capability === "TRACK" && tool.integrationId === row.integrationId);
    if (!tracker) continue;
    const sent = flattenSchema(((row.operation as { inputSchema?: Schema } | null)?.inputSchema ?? {}) as Schema).read(row.arguments as Record<string, unknown>);
    const asked = flattenSchema(tracker.schema);
    const filled = argumentsFor(asked.schema, {}, "", sent);
    if (filled.missing.length) continue;
    const read = await callConnectTool({ actorId: input.actorId, market: input.market, integrationId: tracker.integrationId, toolName: tracker.name, arguments: asked.nest(filled.args), network: input.network, live: input.live }).catch(() => null);
    if (read?.status !== "EXECUTED") continue;
    const data = read.result.data as Record<string, unknown> | null;
    const state = typeof data === "object" && data ? String(data.status ?? data.state ?? "").slice(0, 60) : String(data ?? "").slice(0, 60);
    entries.push({ kind: "TOOL", store: await storeOf(row.partnerId), tool: tracker.name, state: state || "لا حالة من النشاط", at: (row.consumedAt ?? new Date()).toISOString() });
  }
  return entries;
}
