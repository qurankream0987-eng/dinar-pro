/**
 * Jassim Partner Network (item 5, 2026-12-31, DINAR_PARTNER_REGISTRY): one registry of every partner Jassim
 * can show, whatever way it joined, with four levels:
 *
 *   LISTED       shown, and the person is sent to the partner's official channel. Nothing is sent from Jassim.
 *   CONNECTED    services, prices and availability are read from the partner's own source.
 *   OPERATIONAL  Jassim sends the request and receives the partner's acceptance, statuses and cancellation
 *                (by the partner's system, or by its people through the manual link).
 *   INTEGRATED   request, status and cancellation all go system to system.
 *
 * The level is never stored or typed by anyone: it is read from evidence each time (approved partner,
 * verified bindings, authorized tools, published catalog, approved driver review). A brand the owner only
 * lists (Talabat, Careem, …) has no partner record, so it can never read above LISTED. What Jassim may say
 * follows the level: no «تم» before a real confirmation from the partner.
 *
 * Passenger transport is a capability a partner declares, never a separate system: it is offered to
 * customers only after an admin verified the partner's licence and insurance references.
 */
import { tellOwnerSomethingWaits } from "../lib/auto-review";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { businessProfiles, connectIntegrations, connectPartners, db, driverProfiles, partnerRegistryEntries, users, type PartnerPrice } from "@workspace/db";
import { connectCapabilityProfile, type ConnectCapabilityProfile } from "./capability-profile";
import { connectError } from "./provider-registry";
import { connectAudit } from "./partners";

export function partnerRegistryEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_PARTNER_REGISTRY === "true";
}

// ─── Vocabulary ─────────────────────────────────────────────────────────────────────────────────

export const PARTNER_LEVELS = ["LISTED", "CONNECTED", "OPERATIONAL", "INTEGRATED"] as const;
export type PartnerLevel = (typeof PARTNER_LEVELS)[number];
export const LEVEL_LABELS: Record<PartnerLevel, string> = { LISTED: "مُدرج", CONNECTED: "متصل", OPERATIONAL: "تشغيلي", INTEGRATED: "متكامل" };

/** WEBHOOK is part of the vocabulary but never read as evidence yet: an incoming webhook does not move a status today. */
export const CONNECTION_METHODS = ["API", "WEBHOOK", "CATALOG_IMPORT", "MANUAL_CONFIRMATION", "OFFICIAL_REDIRECT"] as const;
export type ConnectionMethod = (typeof CONNECTION_METHODS)[number];
export const METHOD_LABELS: Record<ConnectionMethod, string> = {
  API: "ربط نظام (API)",
  WEBHOOK: "إشعارات من نظامه (Webhook)",
  CATALOG_IMPORT: "استيراد الكتالوج",
  MANUAL_CONFIRMATION: "تأكيد يدوي برابط",
  OFFICIAL_REDIRECT: "تحويل لقناته الرسمية",
};

export const SERVICE_KINDS = ["DELIVERY", "RIDE", "FOOD", "GROCERY", "BOOKING", "RETAIL", "SERVICE"] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];
export const SERVICE_KIND_LABELS: Record<ServiceKind, string> = {
  DELIVERY: "توصيل وشحن",
  RIDE: "نقل ركاب",
  FOOD: "طعام",
  GROCERY: "بقالة",
  BOOKING: "حجوزات",
  RETAIL: "متجر",
  SERVICE: "خدمات",
};

/** Shipment and order classes a partner accepts (what Jassim matches a shipment's needs against). */
export const ORDER_TYPES = ["FOOD", "GROCERY", "ELECTRONICS", "USED_PHONE", "FURNITURE", "APPLIANCES", "DOCUMENTS", "PARCELS", "MULTI_STOP", "PASSENGERS"] as const;
export type OrderType = (typeof ORDER_TYPES)[number];
export const ORDER_TYPE_LABELS: Record<OrderType, string> = {
  FOOD: "طعام",
  GROCERY: "بقالة",
  ELECTRONICS: "إلكترونيات",
  USED_PHONE: "هواتف مستعملة",
  FURNITURE: "أثاث",
  APPLIANCES: "أجهزة منزلية",
  DOCUMENTS: "مستندات",
  PARCELS: "طرود",
  MULTI_STOP: "شحنات متعددة",
  PASSENGERS: "ركاب",
};

const fold = (text: string) => text.replace(/[إأآا]/gu, "ا").replace(/ة/gu, "ه").replace(/ى/gu, "ي").replace(/\s+/gu, " ").trim();
const ORDER_WORDS: [OrderType, RegExp][] = [
  ["FOOD", /طعام|اكل|وجبات|مطاعم/u],
  ["GROCERY", /بقال|سوبر ?ماركت|خضار/u],
  ["ELECTRONICS", /الكترونيات|اجهز[هة] ذكي[هة]/u],
  ["USED_PHONE", /(?:هواتف|جوالات|موبايلات|تلفونات) ?مستعمل/u],
  ["FURNITURE", /اثاث|عفش/u],
  ["APPLIANCES", /اجهز[هة] منزلي[هة]|غسالات|ثلاجات/u],
  ["DOCUMENTS", /مستندات|اوراق|وثائق/u],
  ["PARCELS", /طرود|شحنات|بضائع/u],
  ["MULTI_STOP", /متعدد|عد[هة] عناوين/u],
  ["PASSENGERS", /ركاب|اشخاص|مشاوير/u],
];
const KIND_WORDS: [ServiceKind, RegExp][] = [
  ["RIDE", /نقل (?:ال)?(?:ركاب|اشخاص)|تاكسي|مشاوير|توصيل (?:ال)?(?:ركاب|اشخاص)/u],
  ["DELIVERY", /توصيل|شحن|طرود/u],
  ["FOOD", /طعام|مطعم|اكل/u],
  ["GROCERY", /بقال|سوبر ?ماركت/u],
  ["BOOKING", /حجز|حجوزات|مواعيد/u],
  ["RETAIL", /متجر|بيع/u],
  ["SERVICE", /خدمات|صيان[هة]|تركيب/u],
];
/** Pure: the order classes named in free text («طعام، طرود وهواتف مستعملة»). */
export function orderTypesOf(text: string): OrderType[] {
  const folded = fold(text);
  return ORDER_WORDS.filter(([, pattern]) => pattern.test(folded)).map(([type]) => type);
}
/** Pure: the service kinds named in free text. «نقل ركاب» is RIDE, never plain delivery. */
export function serviceKindsOf(text: string): ServiceKind[] {
  let folded = fold(text);
  const found: ServiceKind[] = [];
  for (const [kind, pattern] of KIND_WORDS) {
    if (!pattern.test(folded)) continue;
    found.push(kind);
    if (kind === "RIDE") folded = folded.replace(new RegExp(pattern.source, "gu"), " ");
  }
  return found;
}
/** Pure: areas from «عمان، الزرقاء و إربد»; short, distinct, at most 20. */
export function areasOf(text: string): string[] {
  return [...new Set(text.split(/[،,؛;\n]|\sو\s/u).map((part) => part.replace(/[^\p{L}\p{N}\s-]/gu, "").trim()).filter((part) => part.length >= 2 && part.length <= 40))].slice(0, 20);
}

// ─── Level from evidence (pure) ─────────────────────────────────────────────────────────────────

export type PathEvidence = "NONE" | "MANUAL" | "TOOL";
export type PartnerEvidence = {
  source: "LISTED" | "CONNECT" | "JASSIM_DRIVERS";
  /** Connect partner APPROVED, driver or company APPROVED, listed entry ACTIVE. */
  approved: boolean;
  /** Services and prices come from the partner's own source (published catalog or an authorized read tool). */
  catalogFromSource: boolean;
  /** How a request reaches the partner: its system's tool, or its people through the manual link. */
  requestPath: PathEvidence;
  /** How acceptance and statuses come back. The manual link carries them (accept, decline, statuses, cancel). */
  statusPath: PathEvidence;
  cancelPath: PathEvidence;
  /** The system tools speak MCP rather than plain API (display only). */
  mcp?: boolean;
};

/** Pure: the honest level, or null while the partner is not approved. A listed brand is never above LISTED. */
export function levelFromEvidence(e: PartnerEvidence): PartnerLevel | null {
  if (!e.approved) return null;
  if (e.source === "LISTED") return "LISTED";
  if (e.source === "JASSIM_DRIVERS") return "OPERATIONAL";
  if (e.requestPath === "TOOL" && e.statusPath === "TOOL" && e.cancelPath === "TOOL") return "INTEGRATED";
  if (e.requestPath !== "NONE" && e.statusPath !== "NONE") return "OPERATIONAL";
  if (e.catalogFromSource) return "CONNECTED";
  return "LISTED";
}

/** Pure: the ways this partner is actually linked, from the same evidence. */
export function methodsFromEvidence(e: PartnerEvidence): ConnectionMethod[] {
  if (e.source === "LISTED") return ["OFFICIAL_REDIRECT"];
  if (e.source === "JASSIM_DRIVERS") return ["MANUAL_CONFIRMATION"];
  const methods: ConnectionMethod[] = [];
  if ([e.requestPath, e.statusPath, e.cancelPath].includes("TOOL")) methods.push("API");
  if ([e.requestPath, e.statusPath, e.cancelPath].includes("MANUAL")) methods.push("MANUAL_CONFIRMATION");
  if (e.catalogFromSource) methods.push("CATALOG_IMPORT");
  return methods.length ? methods : ["OFFICIAL_REDIRECT"];
}

/** Pure: what is missing to reach the next level, in the partner's own words. Empty at the top or before approval. */
export function nextLevelSteps(e: PartnerEvidence): string[] {
  const level = levelFromEvidence(e);
  if (!level || e.source !== "CONNECT") return [];
  if (level === "LISTED") return ["اربط كتالوج خدماتك وأسعارك من موقعك أو نظامك ليصبح متصلًا", "أو استقبل الطلبات برابط بلا نظام لتصبح تشغيليًا"];
  if (level === "CONNECTED") return ["اسمح باستقبال الطلبات: برابط يدوي يقبل منه فريقك الطلب ويحدّث حالته، أو بأداة إنشاء طلب من نظامك"];
  if (level === "OPERATIONAL") {
    const steps: string[] = [];
    if (e.requestPath !== "TOOL") steps.push("أداة إنشاء الطلب من نظامك");
    if (e.statusPath !== "TOOL") steps.push("أداة تتبع الحالة من نظامك");
    if (e.cancelPath !== "TOOL") steps.push("أداة الإلغاء من نظامك");
    return [`ليصبح متكاملًا يلزم: ${steps.join("، ")}`];
  }
  return [];
}

// ─── What Jassim may claim (pure) ───────────────────────────────────────────────────────────────

export type PartnerClaims = { showsCatalog: boolean; showsPrices: boolean; sendsRequests: boolean; liveStatus: boolean; cancels: boolean; redirectOnly: boolean; line: string };
export function claimsFor(level: PartnerLevel | null): PartnerClaims {
  switch (level) {
    case "INTEGRATED":
      return { showsCatalog: true, showsPrices: true, sendsRequests: true, liveStatus: true, cancels: true, redirectOnly: false, line: "يرسل جاسم طلبك إلى نظامه مباشرة ويتابع حالته وإلغاءه منه. لا يُقال «تم» إلا بعد قبوله." };
    case "OPERATIONAL":
      return { showsCatalog: true, showsPrices: true, sendsRequests: true, liveStatus: true, cancels: true, redirectOnly: false, line: "يرسل جاسم طلبك إليه ويبلغك بقبوله وحالاته كما يحدّثها هو. لا يُقال «تم» إلا بعد قبوله." };
    case "CONNECTED":
      return { showsCatalog: true, showsPrices: true, sendsRequests: false, liveStatus: false, cancels: false, redirectOnly: false, line: "يعرض جاسم خدماته وأسعاره كما قرأها من مصدره، والطلب يتم لديه هو." };
    case "LISTED":
      return { showsCatalog: false, showsPrices: false, sendsRequests: false, liveStatus: false, cancels: false, redirectOnly: true, line: "يظهر في جاسم ويحوّلك إلى قناته الرسمية. لا يرسل جاسم طلبًا ولا يؤكد سعرًا." };
    default:
      return { showsCatalog: false, showsPrices: false, sendsRequests: false, liveStatus: false, cancels: false, redirectOnly: false, line: "قيد المراجعة: لا يظهر للزبائن بعد." };
  }
}

export type ClaimEvent = { kind: "SENT"; receiptId?: string } | { kind: "ACCEPTED"; partnerStatus?: string } | { kind: "DELIVERED"; partnerStatus?: string } | { kind: "CANCELLED"; partnerStatus?: string };
/**
 * Pure: the one sentence Jassim may say about a request, or null when the level or the evidence does not
 * allow it. «أُرسل» needs a backend receipt; «قبل» and «سُلّم» need the partner's own status; nothing at all
 * for a listed or connected partner, which Jassim never sends anything to.
 */
export function statusClaim(level: PartnerLevel | null, name: string, event: ClaimEvent): string | null {
  if (!claimsFor(level).sendsRequests) return null;
  switch (event.kind) {
    case "SENT":
      return event.receiptId ? `أُرسل طلبك إلى «${name}» وينتظر قبوله.` : null;
    case "ACCEPTED":
      return event.partnerStatus === "ACCEPTED" ? `قبل «${name}» طلبك.` : null;
    case "DELIVERED":
      return event.partnerStatus === "DELIVERED" ? `أكّد «${name}» التسليم.` : null;
    case "CANCELLED":
      return event.partnerStatus === "CANCELLED" ? `أُلغي الطلب لدى «${name}».` : null;
  }
}

// ─── Evidence from the database ─────────────────────────────────────────────────────────────────

const WRITE_CAPS = new Set(["CREATE", "BOOK", "SCHEDULE"]);
const STATUS_CAPS = new Set(["TRACK", "OBSERVE"]);
/** Pure: Connect evidence from a capability profile (OWNER audience: what the business can do). */
export function evidenceFromProfile(profile: ConnectCapabilityProfile, approved: boolean, mcp = false): PartnerEvidence {
  const via = (caps: Set<string>): PathEvidence => {
    const offers = profile.offers.filter((offer) => caps.has(offer.capability));
    if (offers.some((offer) => offer.via === "TOOL")) return "TOOL";
    return offers.some((offer) => offer.via === "MANUAL_LINK") ? "MANUAL" : "NONE";
  };
  const requestPath = via(WRITE_CAPS);
  // The manual link carries acceptance, statuses and cancellation by itself.
  const manual = requestPath === "MANUAL" || profile.offers.some((offer) => offer.via === "MANUAL_LINK");
  const status = via(STATUS_CAPS);
  const cancel = via(new Set(["CANCEL"]));
  return {
    source: "CONNECT",
    approved,
    catalogFromSource: profile.offers.some((offer) => offer.capability === "READ"),
    requestPath,
    statusPath: status !== "NONE" ? status : manual && requestPath !== "NONE" ? "MANUAL" : "NONE",
    cancelPath: cancel !== "NONE" ? cancel : manual && requestPath !== "NONE" ? "MANUAL" : "NONE",
    mcp,
  };
}

type EntryRow = typeof partnerRegistryEntries.$inferSelect;
export type RegistryView = {
  entryId: string | null;
  subject: { kind: "CONNECT"; partnerId: string } | { kind: "JASSIM_DRIVERS"; driverProfileId: string } | { kind: "LISTED" };
  name: string;
  marketId: string;
  level: PartnerLevel | null;
  levelLabel: string;
  methods: ConnectionMethod[];
  accreditation: "APPROVED" | "PENDING_REVIEW" | "REJECTED" | "SUSPENDED" | "LISTED_BY_OWNER" | "HIDDEN";
  serviceKinds: ServiceKind[];
  orderTypes: OrderType[];
  areas: string[];
  policies: EntryRow["policies"];
  officialUrl: string | null;
  ride: { status: EntryRow["rideStatus"]; offeredToCustomers: boolean };
  claims: PartnerClaims;
  nextSteps: string[];
};

const known = <T extends string>(values: readonly T[], list: unknown): T[] => (Array.isArray(list) ? list.filter((value): value is T => values.includes(value as T)) : []);

function view(input: { entry: EntryRow | null; subject: RegistryView["subject"]; name: string; marketId: string; evidence: PartnerEvidence; accreditation: RegistryView["accreditation"]; defaultKinds?: ServiceKind[] }): RegistryView {
  const level = levelFromEvidence(input.evidence);
  const entry = input.entry;
  const kinds = entry ? known(SERVICE_KINDS, entry.serviceKinds) : [];
  return {
    entryId: entry?.id ?? null,
    subject: input.subject,
    name: input.name,
    marketId: input.marketId,
    level,
    levelLabel: level ? LEVEL_LABELS[level] : "قيد المراجعة",
    methods: level ? methodsFromEvidence(input.evidence) : [],
    accreditation: input.accreditation,
    serviceKinds: kinds.length ? kinds : input.defaultKinds ?? [],
    orderTypes: entry ? known(ORDER_TYPES, entry.orderTypes) : [],
    areas: entry ? (entry.areas as string[]).slice(0, 20) : [],
    policies: entry?.policies ?? {},
    officialUrl: entry?.officialUrl ?? null,
    ride: { status: entry?.rideStatus ?? "NOT_DECLARED", offeredToCustomers: entry?.rideStatus === "VERIFIED" && level !== null },
    claims: claimsFor(level),
    nextSteps: nextLevelSteps(input.evidence),
  };
}

const KIND_FROM_HINT: Partial<Record<string, ServiceKind>> = { DELIVERY: "DELIVERY", RIDE: "RIDE", FOOD: "FOOD", BOOKING: "BOOKING", RETAIL: "RETAIL", SERVICE: "SERVICE" };

/** The registry view of one Connect partner. */
export async function connectPartnerView(partnerId: string): Promise<RegistryView | null> {
  const [partner] = await db.select({ id: connectPartners.id, status: connectPartners.status, marketId: connectPartners.marketId }).from(connectPartners).where(eq(connectPartners.id, partnerId));
  const profile = partner ? await connectCapabilityProfile(partnerId) : null;
  if (!partner || !profile) return null;
  const [entry] = await db.select().from(partnerRegistryEntries).where(eq(partnerRegistryEntries.partnerId, partnerId));
  const mcp = (await db.select({ kind: connectIntegrations.kind }).from(connectIntegrations).where(and(eq(connectIntegrations.partnerId, partnerId), eq(connectIntegrations.lifecycle, "VERIFIED")))).some((row) => row.kind === "MCP");
  const accreditation = partner.status === "APPROVED" ? "APPROVED" : partner.status === "REJECTED" ? "REJECTED" : partner.status === "SUSPENDED" || partner.status === "REVOKED" ? "SUSPENDED" : "PENDING_REVIEW";
  const hint = KIND_FROM_HINT[profile.kindHint.kind];
  return view({ entry: entry ?? null, subject: { kind: "CONNECT", partnerId }, name: profile.businessName, marketId: partner.marketId, evidence: evidenceFromProfile(profile, partner.status === "APPROVED", mcp), accreditation, defaultKinds: hint ? [hint] : [] });
}

/** The registry view of a company or independent driver in Jassim's drivers system. */
export async function driverPartnerView(driverProfileId: string): Promise<RegistryView | null> {
  const [driver] = await db
    .select({ id: driverProfiles.id, status: driverProfiles.status, marketId: driverProfiles.marketId, companyName: driverProfiles.companyName, serviceCity: driverProfiles.serviceCity, serviceAreas: driverProfiles.serviceAreas, name: users.displayName })
    .from(driverProfiles)
    .innerJoin(users, eq(users.id, driverProfiles.userId))
    .where(eq(driverProfiles.id, driverProfileId));
  if (!driver) return null;
  const [entry] = await db.select().from(partnerRegistryEntries).where(eq(partnerRegistryEntries.driverProfileId, driverProfileId));
  const approved = driver.status === "APPROVED";
  const result = view({
    entry: entry ?? null,
    subject: { kind: "JASSIM_DRIVERS", driverProfileId },
    name: driver.companyName ?? driver.name ?? "سائق جاسم",
    marketId: driver.marketId,
    evidence: { source: "JASSIM_DRIVERS", approved, catalogFromSource: false, requestPath: "MANUAL", statusPath: "MANUAL", cancelPath: "MANUAL" },
    accreditation: approved ? "APPROVED" : driver.status === "SUSPENDED" ? "SUSPENDED" : "PENDING_REVIEW",
    defaultKinds: ["DELIVERY"],
  });
  // The driver's own reviewed areas count until the registry names its own.
  if (!result.areas.length) result.areas = [driver.serviceCity ?? "", ...((driver.serviceAreas as string[]) ?? [])].map((area) => area.trim()).filter(Boolean).slice(0, 20);
  return result;
}

function listedView(entry: EntryRow): RegistryView {
  return view({
    entry,
    subject: { kind: "LISTED" },
    name: entry.displayName ?? "شريك",
    marketId: entry.marketId,
    evidence: { source: "LISTED", approved: entry.listingStatus === "ACTIVE", catalogFromSource: false, requestPath: "NONE", statusPath: "NONE", cancelPath: "NONE" },
    accreditation: entry.listingStatus === "ACTIVE" ? "LISTED_BY_OWNER" : "HIDDEN",
  });
}

/** Every partner of a market a customer may see: approved Connect partners, approved drivers' companies and active listed brands. */
export async function marketRegistry(marketId: string, limit = 100): Promise<RegistryView[]> {
  const partners = await db.select({ id: connectPartners.id }).from(connectPartners).where(and(eq(connectPartners.marketId, marketId), eq(connectPartners.status, "APPROVED"))).limit(limit);
  const companies = await db.select({ id: driverProfiles.id }).from(driverProfiles).where(and(eq(driverProfiles.marketId, marketId), eq(driverProfiles.status, "APPROVED"))).limit(limit);
  const listed = await db.select().from(partnerRegistryEntries).where(and(eq(partnerRegistryEntries.marketId, marketId), eq(partnerRegistryEntries.listingStatus, "ACTIVE"))).limit(limit);
  const views: RegistryView[] = [];
  for (const row of partners) {
    const one = await connectPartnerView(row.id);
    if (one) views.push(one);
  }
  for (const row of companies) {
    const one = await driverPartnerView(row.id);
    if (one) views.push(one);
  }
  for (const row of listed) if (!row.partnerId && !row.driverProfileId) views.push(listedView(row));
  const order = (level: PartnerLevel | null) => (level ? PARTNER_LEVELS.indexOf(level) : -1);
  return views.sort((a, b) => order(b.level) - order(a.level) || a.name.localeCompare(b.name, "ar")).slice(0, limit);
}

// ─── Writes ─────────────────────────────────────────────────────────────────────────────────────

export type Subject = { partnerId: string } | { driverProfileId: string };

async function isActiveAdmin(tx: any, actorId: string) {
  const [row] = await tx.select({ role: users.role, status: users.status }).from(users).where(eq(users.id, actorId));
  return row?.role === "ADMIN" && row.status === "ACTIVE";
}

/** The subject's owner and market; a stranger's subject reads as not found. */
async function ownSubject(tx: any, actorId: string, subject: Subject) {
  if ("partnerId" in subject) {
    const [row] = await tx
      .select({ owner: businessProfiles.ownerUserId, marketId: connectPartners.marketId })
      .from(connectPartners)
      .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
      .where(eq(connectPartners.id, subject.partnerId));
    if (!row || row.owner !== actorId) throw connectError(404, "NOT_FOUND", "الشريك غير موجود");
    return { marketId: row.marketId as string, column: partnerRegistryEntries.partnerId, id: subject.partnerId, auditPartner: subject.partnerId as string | null };
  }
  const [row] = await tx.select({ owner: driverProfiles.userId, marketId: driverProfiles.marketId }).from(driverProfiles).where(eq(driverProfiles.id, subject.driverProfileId));
  if (!row || row.owner !== actorId) throw connectError(404, "NOT_FOUND", "الشريك غير موجود");
  return { marketId: row.marketId as string, column: partnerRegistryEntries.driverProfileId, id: subject.driverProfileId, auditPartner: null };
}

async function lockedEntry(tx: any, actorId: string, subject: Subject) {
  const own = await ownSubject(tx, actorId, subject);
  let [entry] = await tx.select().from(partnerRegistryEntries).where(eq(own.column, own.id)).for("update");
  if (!entry) {
    const id = randomUUID();
    await tx.insert(partnerRegistryEntries).values({ id, marketId: own.marketId, ...("partnerId" in subject ? { partnerId: subject.partnerId } : { driverProfileId: subject.driverProfileId }), createdBy: actorId }).onConflictDoNothing();
    [entry] = await tx.select().from(partnerRegistryEntries).where(eq(own.column, own.id)).for("update");
  }
  return { entry: entry as EntryRow, own };
}

export type RegistryPatch = { serviceKinds?: ServiceKind[]; orderTypes?: OrderType[]; areas?: string[]; policies?: EntryRow["policies"]; prices?: PartnerPrice[] };
/** The "every other area" key of a price table. */
export const OTHER_AREAS = "*";
const AMOUNT = /^\d{1,6}(?:\.\d{1,3})?$/;
const western = (text: string) => text.replace(/[٠-٩]/gu, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace(/[٫,]/u, ".");
/**
 * Pure: a written price table, «عمان 2، الزرقاء 3.5، باقي المناطق 4», as rows. Null when any part is not «area
 * amount», so nothing half-read is saved.
 */
export function pricesOf(text: string): PartnerPrice[] | null {
  const parts = text.split(/[،;؛\n]|,(?!\d)/u).map((part) => part.trim()).filter(Boolean);
  if (!parts.length || parts.length > 20) return null;
  const rows: PartnerPrice[] = [];
  for (const part of parts) {
    const found = /^(.{2,40}?)\s*[:：-]?\s*([\d٠-٩]{1,6}(?:[.,٫][\d٠-٩]{1,3})?)\s*(?:دينار|د\.?ا|jod|JOD|دنانير)?$/u.exec(part);
    if (!found) return null;
    const area = found[1]!.trim();
    const amount = western(found[2]!);
    if (!AMOUNT.test(amount) || Number(amount) <= 0) return null;
    rows.push({ area: /^(?:باقي|بقية|كل|أي|اي|غير\s+ذلك|الباقي)(?:\s+(?:ال)?مناطق)?$|^(?:ال)?مناطق\s+(?:ال)?أخرى$|^(?:ال)?مناطق\s+(?:ال)?اخرى$/u.test(area) ? OTHER_AREAS : area, amount });
  }
  return [...new Map(rows.map((row) => [row.area, row])).values()];
}
const clean = (text: unknown, max: number) => (typeof text === "string" ? text.replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, max) : undefined);

/**
 * The owner states the partner's facts: kinds, order types, areas, policies. RIDE is never set this way;
 * it is declared with its licence and insurance references, and offered only after review.
 */
export async function updateRegistryFacts(actorId: string, subject: Subject, patch: RegistryPatch) {
  if (!partnerRegistryEnabled()) throw connectError(404, "NOT_FOUND", "غير متاح");
  return db.transaction(async (tx) => {
    const { entry, own } = await lockedEntry(tx, actorId, subject);
    const kinds = patch.serviceKinds ? known(SERVICE_KINDS, patch.serviceKinds).filter((kind) => kind !== "RIDE") : undefined;
    const keepRide = (entry.serviceKinds as string[]).includes("RIDE");
    const policies = patch.policies
      ? Object.fromEntries(Object.entries({ cancellation: clean(patch.policies.cancellation, 200), liability: clean(patch.policies.liability, 200), hours: clean(patch.policies.hours, 120) }).filter(([, value]) => value))
      : undefined;
    const set = {
      ...(kinds ? { serviceKinds: [...new Set([...kinds, ...(keepRide ? ["RIDE"] : [])])].slice(0, 10) } : {}),
      ...(patch.orderTypes ? { orderTypes: [...new Set(known(ORDER_TYPES, patch.orderTypes))].slice(0, 12) } : {}),
      ...(patch.areas ? { areas: [...new Set(patch.areas.map((area) => clean(area, 40)!).filter((area) => area && area.length >= 2))].slice(0, 20) } : {}),
      ...(policies || patch.prices ? { policies: { ...(entry.policies ?? {}), ...(policies ?? {}), ...(patch.prices ? { prices: patch.prices.slice(0, 20) } : {}) } } : {}),
    };
    if (!Object.keys(set).length) throw connectError(400, "NOTHING_TO_CHANGE", "لا شيء لتغييره");
    await tx.update(partnerRegistryEntries).set({ ...set, revision: entry.revision + 1, updatedAt: new Date() }).where(eq(partnerRegistryEntries.id, entry.id));
    if (own.auditPartner) await connectAudit(tx, own.auditPartner, actorId, "OWNER", "PARTNER_REGISTRY_FACTS_SET", { fields: Object.keys(set) });
    return { entryId: entry.id };
  });
}

/** The owner declares passenger transport with the references of its licence and insurance; an admin reviews them. */
export async function declareRide(actorId: string, subject: Subject, refs: { licenceRef: string; insuranceRef: string }) {
  if (!partnerRegistryEnabled()) throw connectError(404, "NOT_FOUND", "غير متاح");
  const licenceRef = clean(refs.licenceRef, 60);
  const insuranceRef = clean(refs.insuranceRef, 60);
  if (!licenceRef || licenceRef.length < 3 || !insuranceRef || insuranceRef.length < 3) throw connectError(400, "RIDE_REFS_REQUIRED", "نقل الركاب يحتاج رقم الترخيص ورقم وثيقة التأمين");
  const declared = await db.transaction(async (tx) => {
    const { entry, own } = await lockedEntry(tx, actorId, subject);
    if (entry.rideStatus === "VERIFIED") throw connectError(409, "RIDE_ALREADY_VERIFIED", "نقل الركاب معتمد لهذا الشريك");
    await tx
      .update(partnerRegistryEntries)
      .set({ rideStatus: "PENDING", rideLicenceRef: licenceRef, rideInsuranceRef: insuranceRef, rideReviewedBy: null, rideReviewedAt: null, serviceKinds: [...new Set([...(entry.serviceKinds as string[]), "RIDE"])].slice(0, 10), orderTypes: [...new Set([...(entry.orderTypes as string[]), "PASSENGERS"])].slice(0, 12), revision: entry.revision + 1, updatedAt: new Date() })
      .where(eq(partnerRegistryEntries.id, entry.id));
    if (own.auditPartner) await connectAudit(tx, own.auditPartner, actorId, "OWNER", "PARTNER_RIDE_DECLARED", {});
    return { entryId: entry.id, rideStatus: "PENDING" as const };
  });
  tellOwnerSomethingWaits();
  return declared;
}

/** An active admin verifies or rejects a declared passenger transport, or suspends a verified one. */
export async function reviewRide(actorId: string, entryId: string, decision: "VERIFIED" | "REJECTED" | "SUSPENDED") {
  if (!partnerRegistryEnabled()) throw connectError(404, "NOT_FOUND", "غير متاح");
  return db.transaction(async (tx) => {
    if (!(await isActiveAdmin(tx, actorId))) throw connectError(404, "NOT_FOUND", "غير متاح");
    const [entry] = await tx.select().from(partnerRegistryEntries).where(eq(partnerRegistryEntries.id, entryId)).for("update");
    if (!entry) throw connectError(404, "NOT_FOUND", "الطلب غير موجود");
    const allowed = decision === "SUSPENDED" ? entry.rideStatus === "VERIFIED" : entry.rideStatus === "PENDING";
    if (!allowed) throw connectError(409, "RIDE_STATUS_CONFLICT", "حالة نقل الركاب لا تسمح بهذا القرار الآن");
    await tx.update(partnerRegistryEntries).set({ rideStatus: decision, rideReviewedBy: actorId, rideReviewedAt: new Date(), revision: entry.revision + 1, updatedAt: new Date() }).where(eq(partnerRegistryEntries.id, entryId));
    if (entry.partnerId) await connectAudit(tx, entry.partnerId, actorId, "ADMIN", "PARTNER_RIDE_REVIEWED", { decision });
    return { entryId, rideStatus: decision };
  });
}

/** Declared passenger transports waiting for review, for an active admin of the market. */
export async function pendingRideReviews(actorId: string, marketId: string) {
  if (!partnerRegistryEnabled() || !(await isActiveAdmin(db, actorId))) return null;
  return db
    .select({ id: partnerRegistryEntries.id, partnerId: partnerRegistryEntries.partnerId, driverProfileId: partnerRegistryEntries.driverProfileId, licenceRef: partnerRegistryEntries.rideLicenceRef, insuranceRef: partnerRegistryEntries.rideInsuranceRef })
    .from(partnerRegistryEntries)
    .where(and(eq(partnerRegistryEntries.marketId, marketId), eq(partnerRegistryEntries.rideStatus, "PENDING")))
    .limit(30);
}

/** Pure: an official address is a plain https address with no credentials, port, query or fragment. */
export function officialUrlOf(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)) return null;
    return url.href.length <= 300 ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * An active admin lists a brand with its official address only (no partnership yet): it is shown as
 * LISTED and the person is sent to that address. Nothing is read from the brand's site.
 */
export async function addListedPartner(actorId: string, marketId: string, input: { name: string; officialUrl: string; serviceKinds?: ServiceKind[]; areas?: string[] }) {
  if (!partnerRegistryEnabled()) throw connectError(404, "NOT_FOUND", "غير متاح");
  const name = clean(input.name, 80);
  const officialUrl = officialUrlOf(input.officialUrl);
  if (!name || name.length < 2) throw connectError(400, "NAME_REQUIRED", "اسم الشريك مطلوب");
  if (!officialUrl) throw connectError(400, "OFFICIAL_URL_INVALID", "العنوان الرسمي يجب أن يكون رابط https بلا معاملات");
  return db.transaction(async (tx) => {
    if (!(await isActiveAdmin(tx, actorId))) throw connectError(404, "NOT_FOUND", "غير متاح");
    const id = randomUUID();
    const kinds = known(SERVICE_KINDS, input.serviceKinds ?? []).filter((kind) => kind !== "RIDE");
    await tx.insert(partnerRegistryEntries).values({ id, marketId, displayName: name, officialUrl, serviceKinds: kinds, areas: (input.areas ?? []).slice(0, 20), createdBy: actorId });
    return { entryId: id, level: "LISTED" as const };
  });
}

/** An active admin hides or shows again a listed brand. */
export async function setListingStatus(actorId: string, entryId: string, status: "ACTIVE" | "HIDDEN") {
  if (!partnerRegistryEnabled()) throw connectError(404, "NOT_FOUND", "غير متاح");
  return db.transaction(async (tx) => {
    if (!(await isActiveAdmin(tx, actorId))) throw connectError(404, "NOT_FOUND", "غير متاح");
    const [entry] = await tx.select({ id: partnerRegistryEntries.id, revision: partnerRegistryEntries.revision }).from(partnerRegistryEntries).where(eq(partnerRegistryEntries.id, entryId)).for("update");
    if (!entry) throw connectError(404, "NOT_FOUND", "الشريك غير موجود");
    await tx.update(partnerRegistryEntries).set({ listingStatus: status, revision: entry.revision + 1, updatedAt: new Date() }).where(eq(partnerRegistryEntries.id, entryId));
    return { entryId, status };
  });
}

// ─── The passenger-transport gate ───────────────────────────────────────────────────────────────

/**
 * With the registry on, a business whose kind is passenger transport is offered to customers only once its
 * licence and insurance were verified. Without the registry nothing changes.
 */
export async function withRideAccreditation<T extends { partnerId: string; kindHint: { kind: string } }>(profiles: T[]): Promise<T[]> {
  if (!partnerRegistryEnabled()) return profiles;
  const rides = profiles.filter((profile) => profile.kindHint.kind === "RIDE").map((profile) => profile.partnerId);
  if (!rides.length) return profiles;
  const verified = new Set(
    (await db.select({ partnerId: partnerRegistryEntries.partnerId }).from(partnerRegistryEntries).where(and(inArray(partnerRegistryEntries.partnerId, rides), eq(partnerRegistryEntries.rideStatus, "VERIFIED")))).map((row) => row.partnerId),
  );
  return profiles.filter((profile) => profile.kindHint.kind !== "RIDE" || verified.has(profile.partnerId));
}
