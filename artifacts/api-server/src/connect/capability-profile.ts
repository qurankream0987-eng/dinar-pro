/**
 * Jassim Connect G1 (2026-12-22): one capability profile per connected business.
 *
 * Read-only and general: what a connected business offers is computed from its owner-authorized
 * tools (capability + the argument names of the owner-reviewed input schema), whatever the way it
 * connected (API, MCP, manual link). A business connected by website only offers reading its
 * services and prices, and requests through the manual link once it has one.
 *
 * The kind («توصيل»، «مطعم»، …) is a hint only, for display and ordering: Jassim suggests one from
 * tool names and the business category, and the owner confirms or changes it on a card. The profile
 * grants nothing: every call still goes through `decideToolUse` in binding.ts.
 */
import { and, eq, inArray } from "drizzle-orm";
import { businessProfiles, connectIntegrations, connectOffers, connectPartners, connectTools, db } from "@workspace/db";
import { isConnectCapability, type ConnectCapability } from "./binding";
import { connectError } from "./provider-registry";
import { connectAudit } from "./partners";

// ─── Inputs: generic slots named from schema argument names (never provider descriptions) ───────

export const CONNECT_SLOTS = ["ORIGIN", "DESTINATION", "ITEM", "QUANTITY", "PARTY_SIZE", "TIME", "LOCATION", "CONTACT", "DETAILS"] as const;
export type ConnectSlot = (typeof CONNECT_SLOTS)[number];
export const SLOT_LABELS: Record<ConnectSlot, string> = {
  ORIGIN: "مكان الانطلاق",
  DESTINATION: "الوجهة",
  ITEM: "الصنف أو الخدمة",
  QUANTITY: "الكمية",
  PARTY_SIZE: "عدد الأشخاص",
  TIME: "الموعد",
  LOCATION: "الموقع",
  CONTACT: "بيانات التواصل",
  DETAILS: "تفاصيل الطلب",
};
const SLOT_WORDS: [ConnectSlot, RegExp][] = [
  ["ORIGIN", /^(?:from|origin|pickup|pick_?up|source|start)|(?:from|origin|pickup)(?:_?(?:address|location|point|lat|lng))?$/i],
  ["DESTINATION", /^(?:to|destination|dropoff|drop_?off|dest|end)|(?:destination|dropoff|deliver(?:y)?_?(?:address|to)?)$/i],
  ["PARTY_SIZE", /(?:passengers?|guests?|people|persons?|party_?size|seats?|covers)/i],
  ["QUANTITY", /(?:qty|quantity|count|units?|amount_?items?)/i],
  ["TIME", /(?:time|date|when|slot|schedul|at$|datetime|start_?at|appointment)/i],
  ["ITEM", /(?:item|product|sku|menu|dish|service|variant|offer)/i],
  ["LOCATION", /(?:location|lat|lng|lon|address|area|city|zone)/i],
  ["CONTACT", /(?:phone|mobile|email|name|customer)/i],
  ["DETAILS", /(?:details?|notes?|comment|description|message|request)/i],
];
export function slotOf(argument: string): ConnectSlot | null {
  const name = argument.trim();
  for (const [slot, pattern] of SLOT_WORDS) if (pattern.test(name)) return slot;
  return null;
}

export const CAPABILITY_LABELS: Record<ConnectCapability, string> = {
  READ: "قراءة الخدمات والأسعار",
  SEARCH: "البحث",
  DISCOVER: "الاستكشاف",
  OBSERVE: "متابعة الحالة",
  TRACK: "التتبع",
  CREATE: "تقديم طلب",
  UPDATE: "تعديل طلب",
  DELETE: "حذف",
  BOOK: "الحجز",
  SCHEDULE: "تحديد موعد",
  MESSAGE: "مراسلة النشاط",
  PAY: "الدفع لدى النشاط",
  REFUND: "الاسترداد",
  CANCEL: "الإلغاء",
};

// ─── The kind hint ──────────────────────────────────────────────────────────────────────────────

export const CONNECT_KIND_HINTS = ["DELIVERY", "RIDE", "FOOD", "BOOKING", "RETAIL", "SERVICE", "OTHER"] as const;
export type ConnectKindHint = (typeof CONNECT_KIND_HINTS)[number];
export const KIND_LABELS: Record<ConnectKindHint, string> = {
  DELIVERY: "توصيل وشحن",
  RIDE: "نقل أشخاص",
  FOOD: "مطعم وطعام",
  BOOKING: "حجوزات ومواعيد",
  RETAIL: "متجر",
  SERVICE: "خدمات",
  OTHER: "أخرى",
};
const KIND_WORDS: [ConnectKindHint, RegExp][] = [
  ["RIDE", /(?:ride|trip|taxi|driver|passenger|cab|transport)/i],
  ["DELIVERY", /(?:deliver|shipment|parcel|courier|shipping|dispatch|logistic)/i],
  ["FOOD", /(?:menu|dish|meal|restaurant|food|kitchen|cafe)/i],
  ["BOOKING", /(?:book|reserv|appointment|slot|table|room|clinic)/i],
  ["RETAIL", /(?:product|sku|cart|stock|inventory|catalog)/i],
  ["SERVICE", /(?:service|repair|cleaning|maintenance|job)/i],
];
const CATEGORY_KIND: [RegExp, ConnectKindHint][] = [
  [/(?:delivery|logistic|shipping|courier)/i, "DELIVERY"],
  [/(?:transport|taxi|ride)/i, "RIDE"],
  [/(?:restaurant|food|cafe|bakery)/i, "FOOD"],
  [/(?:clinic|salon|hotel|booking|health|beauty)/i, "BOOKING"],
  [/(?:service|repair|cleaning)/i, "SERVICE"],
  [/(?:retail|store|shop|electronics|fashion|grocery)/i, "RETAIL"],
];
export function isConnectKindHint(value: unknown): value is ConnectKindHint {
  return typeof value === "string" && (CONNECT_KIND_HINTS as readonly string[]).includes(value);
}

/** Deterministic: tool names first (most specific), then the business category; else OTHER. */
export function suggestKindHint(toolNames: readonly string[], categoryKey: string | null | undefined): ConnectKindHint {
  const scores = new Map<ConnectKindHint, number>();
  for (const name of toolNames) for (const [kind, pattern] of KIND_WORDS) if (pattern.test(name)) scores.set(kind, (scores.get(kind) ?? 0) + 1);
  const best = [...scores.entries()].sort((a, b) => b[1] - a[1] || CONNECT_KIND_HINTS.indexOf(a[0]) - CONNECT_KIND_HINTS.indexOf(b[0]))[0];
  if (best) return best[0];
  for (const [pattern, kind] of CATEGORY_KIND) if (pattern.test(categoryKey ?? "")) return kind;
  return "OTHER";
}

// ─── The profile ────────────────────────────────────────────────────────────────────────────────

export type ConnectOffer = {
  capability: ConnectCapability;
  label: string;
  via: "TOOL" | "MANUAL_LINK" | "WEBSITE";
  inputs: ConnectSlot[];
  requiredInputs: ConnectSlot[];
  tools: number;
};
export type ConnectCapabilityProfile = {
  partnerId: string;
  /** Internal (routing and pause checks); never shown to a customer. */
  ownerUserId: string;
  businessId: string;
  businessName: string;
  marketId: string;
  websiteOnly: boolean;
  offers: ConnectOffer[];
  kindHint: { kind: ConnectKindHint; label: string; source: "OWNER" | "SUGGESTED"; suggested: ConnectKindHint };
  /** The profile is a description: it authorizes no call. */
  grantsNothing: true;
};

type SchemaLike = { properties?: Record<string, unknown>; required?: unknown };
const slotsOf = (names: readonly string[]) => [...new Set(names.map(slotOf).filter((slot): slot is ConnectSlot => slot !== null))];

/** Pure: offers from authorized tools (already filtered to verified bindings and granted capabilities). */
export function offersFromTools(tools: readonly { name: string; capability: string; operation: unknown }[]): ConnectOffer[] {
  const byCapability = new Map<ConnectCapability, ConnectOffer>();
  for (const tool of tools) {
    if (!isConnectCapability(tool.capability)) continue;
    const operation = (tool.operation ?? {}) as { protocol?: string; inputSchema?: SchemaLike };
    const properties = Object.keys(operation.inputSchema?.properties ?? {}).slice(0, 40);
    const required = Array.isArray(operation.inputSchema?.required) ? (operation.inputSchema!.required as unknown[]).filter((item): item is string => typeof item === "string") : [];
    const via = operation.protocol === "MANUAL" ? "MANUAL_LINK" : "TOOL";
    const current = byCapability.get(tool.capability) ?? { capability: tool.capability, label: CAPABILITY_LABELS[tool.capability], via, inputs: [], requiredInputs: [], tools: 0 };
    current.inputs = [...new Set([...current.inputs, ...slotsOf(properties)])];
    // A slot is required only if every tool of this capability requires it.
    const req = slotsOf(required);
    current.requiredInputs = current.tools === 0 ? req : current.requiredInputs.filter((slot) => req.includes(slot));
    if (current.via !== via && via === "TOOL") current.via = "TOOL";
    current.tools += 1;
    byCapability.set(tool.capability, current);
  }
  return [...byCapability.values()].sort((a, b) => a.capability.localeCompare(b.capability));
}

/**
 * OWNER: every authorized tool (what the business can do). CUSTOMER: only tools the owner opened to
 * customers, the same rule the tool router and the connector apply (READ via publicRead, WRITE via
 * customerWrite), so a profile never promises a customer what the call would refuse.
 */
export type ProfileAudience = "OWNER" | "CUSTOMER";

async function profileRows(partnerIds: readonly string[], audience: ProfileAudience = "OWNER") {
  if (!partnerIds.length) return [];
  const partners = await db
    .select({ id: connectPartners.id, marketId: connectPartners.marketId, status: connectPartners.status, businessId: businessProfiles.id, owner: businessProfiles.ownerUserId, name: businessProfiles.displayName, categoryKey: businessProfiles.categoryKey, prefs: businessProfiles.integrationPreferences })
    .from(connectPartners)
    .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
    .where(inArray(connectPartners.id, [...partnerIds]));
  const integrations = await db
    .select({ id: connectIntegrations.id, partnerId: connectIntegrations.partnerId, granted: connectIntegrations.grantedCapabilities })
    .from(connectIntegrations)
    .where(and(inArray(connectIntegrations.partnerId, [...partnerIds]), eq(connectIntegrations.status, "APPROVED"), eq(connectIntegrations.lifecycle, "VERIFIED")));
  const tools = integrations.length
    ? await db
        .select({ integrationId: connectTools.integrationId, name: connectTools.name, capability: connectTools.capability, operation: connectTools.operation, access: connectTools.access, publicRead: connectTools.publicRead, customerWrite: connectTools.customerWrite })
        .from(connectTools)
        .where(and(inArray(connectTools.integrationId, integrations.map((row) => row.id)), eq(connectTools.status, "AUTHORIZED")))
    : [];
  const published = await db
    .select({ partnerId: connectOffers.partnerId })
    .from(connectOffers)
    .where(and(inArray(connectOffers.partnerId, [...partnerIds]), eq(connectOffers.status, "PUBLISHED")));
  const withCatalog = new Set(published.map((row) => row.partnerId));
  return partners.map((partner) => {
    const own = integrations.filter((row) => row.partnerId === partner.id);
    const granted = new Map(own.map((row) => [row.id, new Set((row.granted as string[] | null) ?? [])]));
    const usable = tools.filter(
      (tool) =>
        granted.has(tool.integrationId) &&
        granted.get(tool.integrationId)!.has(tool.capability) &&
        (audience === "OWNER" || (tool.access === "READ" ? tool.publicRead : tool.customerWrite)),
    );
    return { partner, usable, hasCatalog: withCatalog.has(partner.id) };
  });
}

function buildProfile(row: Awaited<ReturnType<typeof profileRows>>[number]): ConnectCapabilityProfile {
  const { partner, usable, hasCatalog } = row;
  const offers = offersFromTools(usable);
  const websiteOnly = !usable.some((tool) => ((tool.operation ?? {}) as { protocol?: string }).protocol !== "MANUAL") && hasCatalog;
  if (hasCatalog && !offers.some((offer) => offer.capability === "READ"))
    offers.unshift({ capability: "READ", label: CAPABILITY_LABELS.READ, via: "WEBSITE", inputs: ["ITEM"], requiredInputs: [], tools: 0 });
  const suggested = suggestKindHint(usable.map((tool) => tool.name), partner.categoryKey);
  const stored = (partner.prefs as { connectKindHint?: { kind?: unknown } } | null)?.connectKindHint?.kind;
  const kind = isConnectKindHint(stored) ? stored : suggested;
  return {
    partnerId: partner.id,
    ownerUserId: partner.owner,
    businessId: partner.businessId,
    businessName: partner.name,
    marketId: partner.marketId,
    websiteOnly,
    offers,
    kindHint: { kind, label: KIND_LABELS[kind], source: isConnectKindHint(stored) ? "OWNER" : "SUGGESTED", suggested },
    grantsNothing: true,
  };
}

/** One partner's profile (no ownership needed for the public description of an approved partner). */
export async function connectCapabilityProfile(partnerId: string): Promise<ConnectCapabilityProfile | null> {
  const [row] = await profileRows([partnerId]);
  return row ? buildProfile(row) : null;
}

/** Profiles of every APPROVED partner of a market, for the G2 intent router. */
export async function marketCapabilityProfiles(marketId: string, limit = 200, audience: ProfileAudience = "OWNER"): Promise<ConnectCapabilityProfile[]> {
  const ids = await db
    .select({ id: connectPartners.id })
    .from(connectPartners)
    .where(and(eq(connectPartners.marketId, marketId), eq(connectPartners.status, "APPROVED")))
    .limit(limit);
  return (await profileRows(ids.map((row) => row.id), audience)).map(buildProfile);
}

/** The owner confirms or changes the hint. A hint is display only: it is audited, and grants nothing. */
export async function setConnectKindHint(actorId: string, partnerId: string, kind: unknown) {
  if (!isConnectKindHint(kind)) throw connectError(400, "KIND_INVALID", "نوع غير معروف");
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ businessId: businessProfiles.id, owner: businessProfiles.ownerUserId, prefs: businessProfiles.integrationPreferences, revision: businessProfiles.revision })
      .from(connectPartners)
      .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
      .where(eq(connectPartners.id, partnerId))
      .for("update");
    // A stranger's partner reads as not found.
    if (!row || row.owner !== actorId) throw connectError(404, "NOT_FOUND", "النشاط غير موجود");
    const prefs = (row.prefs ?? {}) as Record<string, unknown>;
    await tx
      .update(businessProfiles)
      .set({ integrationPreferences: { ...prefs, connectKindHint: { kind, confirmedAt: new Date().toISOString() } }, revision: row.revision + 1, updatedAt: new Date() })
      .where(eq(businessProfiles.id, row.businessId));
    await connectAudit(tx, partnerId, actorId, "OWNER", "CONNECT_KIND_HINT_SET", { kind });
    return { partnerId, kind, label: KIND_LABELS[kind] };
  });
}
