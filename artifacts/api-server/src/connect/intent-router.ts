/**
 * Jassim Connect G2 (2026-12-22): one general intent router over every connected business of the
 * market. A request in the conversation («وصّلني من الجامعة إلى الدوار السابع»، «أبغى برجر»،
 * «احجز موعد بكرة») is read by fixed server code (the model decides nothing here), matched with the
 * businesses whose G1 profile offers the needed capability *to customers*, and answered with them and
 * what is still missing. Nothing is sent to any business here: the request itself is G3 (offer →
 * confirmation → receipt → tracking card).
 *
 *   - The kind (ride, delivery, food, booking) is only a hint: it orders the businesses and keeps a
 *     restaurant out of a ride request, but every offer still comes from granted, authorized tools.
 *   - A business whose Connect is paused offers nothing.
 *   - No matching business: said plainly, never a made-up price or business. For a request that may
 *     also be a marketplace product («أبغى برجر»), the marketplace answers instead.
 */
import { connectAccess } from "./access-gate";
import { withRideAccreditation } from "./partner-registry";
import { marketCapabilityProfiles, SLOT_LABELS, type ConnectCapabilityProfile, type ConnectKindHint, type ConnectSlot } from "./capability-profile";
import type { ConnectCapability } from "./binding";
import { foldArabicLetters, normalizeDigits } from "../ai/arabic-normalization";
import { isJassimDriversPartner } from "./jassim-drivers-config";

export type ConnectIntentKind = Extract<ConnectKindHint, "RIDE" | "DELIVERY" | "FOOD" | "BOOKING" | "SERVICE">;
export type ConnectIntent = {
  kind: ConnectIntentKind;
  /** Any one of these, in order of preference. */
  capabilities: ConnectCapability[];
  slots: Partial<Record<ConnectSlot, string>>;
  /** A service request only Connect can answer (a ride, a delivery, a booking); false when the marketplace may answer. */
  serviceOnly: boolean;
  quoteOnly: boolean;
};

/** The order capability each kind prefers first (a restaurant's order before its table booking). */
const ORDER: Record<ConnectIntentKind, ConnectCapability[]> = {
  RIDE: ["BOOK", "CREATE", "SCHEDULE"],
  DELIVERY: ["CREATE", "BOOK", "SCHEDULE"],
  FOOD: ["CREATE", "BOOK"],
  BOOKING: ["BOOK", "SCHEDULE", "CREATE"],
  SERVICE: ["BOOK", "SCHEDULE", "CREATE"],
};
const PATTERNS: { kind: ConnectIntentKind; pattern: RegExp; serviceOnly: boolean }[] = [
  // «وصلني» is also «it reached me» («خلص وصلني الغرض؟»): a ride only with a place («من …»، «إلى …»),
  // alone as the whole request, or as a ride noun with a request verb.
  { kind: "RIDE", pattern: /(?:^|\s)(?:وصلني|اوصلني|توصلني|ودني|وديني|خذني|(?:كيف|ابي|ابغي|اريد|بدي)\s+(?:اروح|اوصل|اذهب|اطلع))\s+(?:من|الى|الي|لعند|لحد)\s|^(?:جاسم\s+)?(?:وصلني|ودني|وديني|خذني)(?:\s+(?:لو سمحت|بليز|الحين))?$|(?:^|\s)(?:ابي|ابغي|اريد|بدي|اطلب|اطلبلي|احتاج)\s+(?:لي\s+)?(?:تاكسي|تكسي|كابتن|مشوار|سياره اجره)(?:\s|$)/u, serviceOnly: true },
  // A request verb is needed: «هل فيه توصيل؟» about a listing is a marketplace question.
  { kind: "DELIVERY", pattern: /(?:^|\s)(?:(?:ابي|ابغي|اريد|بدي|اطلب|اطلبلي|احتاج)\s+(?:لي\s+)?(?:توصيل|مندوب|شحن)|ارسل\s+(?:طرد|غرض|شحنه)|اشحن\s+(?:طرد|غرض|شحنه)|وصل\s+(?:الطرد|الغرض|الاغراض|الشحنه))(?:\s|$)/u, serviceOnly: true },
  // An appointment, a table or a room: «احجز لي الغسالة» alone is a marketplace reservation.
  // «أريد طاولة طعام», «أبغى غرفة نوم» are furniture: after a wanting verb a table or a room is a
  // booking only when people, a time or a place to book follows. «احجز طاولة» always is.
  { kind: "BOOKING", pattern: /(?:^|\s)(?:(?:احجز|احجزلي|حجز)\s+(?:لي\s+)?(?:موعد|ميعاد|طاوله|غرفه)|(?:ابي|ابغي|اريد|بدي)\s+(?:لي\s+)?(?:(?:موعد|ميعاد)|(?:طاوله|غرفه)(?=\s.*(?:لشخص|لشخصين|اشخاص|افراد|نفرين|الليله|اليوم|بكره|بكرا|غدا|الساعه|مطعم|فندق|ليله|ليلتين)(?:\s|$)))|موعد\s+(?:عند|في|مع))(?:\s|$)/u, serviceOnly: true },
  { kind: "FOOD", pattern: /(?:^|\s)(?:ابي|ابغي|ابغى|اريد|بدي|اطلب|اطلبلي|جوعان)\s+(?:لي\s+)?(?:[^\s]+\s+)?(?:برجر|بيتزا|شاورما|وجبه|غدا|عشا|فطور|اكل|سندويش|مشاوي|كبسه|منسف)(?:\s|$)/u, serviceOnly: false },
];
const QUOTE = /(?:^|\s)(?:كم\s+(?:سعر|يكلف|تكلف|الاجره|الكلفه|التوصيل)|بكم|سعر\s+(?:التوصيل|المشوار))(?:\s|$)/u;
const STOP = String.raw`(?=\s+(?:الساعه|بكره|بكرا|اليوم|الحين|الان|الليله|بعد|من|الي|الى|لعدد|ل\d|\d+\s*(?:اشخاص|ركاب|نفر))|\s*$)`;

const fold = (message: string) =>
  foldArabicLetters(normalizeDigits(message))
    .replace(/ة/g, "ه")
    .replace(/[؟?!.،,]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/**
 * The person's own marketplace order and its courier («أبي مندوب يوصل طلبي», «أبي مندوب غيره») belong
 * to the marketplace delivery flow, never to a connected business.
 */
export const OWN_ORDER_DELIVERY = /(?:^|\s)(?:طلبي|طلباتي|طلبيتي|الطلب|الطلبيه|طلبيه)(?:\s|$)|(?:^|\s)(?:مندوب|سايق|سائق|كابتن)\s+(?:غيره|غير|ثاني|اخر|بديل|جديد)(?:\s|$)/u;

/** Pure: the intent and the inputs said in the message; undefined when it is not a Connect request. */
export function connectIntentOf(message: string): ConnectIntent | undefined {
  const text = fold(message);
  if (OWN_ORDER_DELIVERY.test(text)) return undefined;
  const hit = PATTERNS.find((entry) => entry.pattern.test(text));
  if (!hit) return undefined;
  const slots: Partial<Record<ConnectSlot, string>> = {};
  const origin = new RegExp(String.raw`(?:^|\s)من\s+(.{2,60}?)${STOP}`, "u").exec(text)?.[1];
  const destination = new RegExp(String.raw`(?:^|\s)(?:الى|الي|لعند|لحد)\s+(.{2,60}?)${STOP}`, "u").exec(text)?.[1];
  if (origin) slots.ORIGIN = origin.trim();
  if (destination) slots.DESTINATION = destination.trim();
  const time = /(?:^|\s)(الحين|الان|اليوم|بكره|بكرا|الليله|بعد\s+\d+\s*(?:دقيقه|دقائق|ساعه|ساعات)|الساعه\s+\d{1,2}(?::\d{2})?(?:\s*(?:الصبح|العصر|المغرب|بالليل|مساء|صباحا))?)(?=\s|$)/u.exec(text)?.[1];
  if (time) slots.TIME = time.trim();
  const party = /(\d{1,2})\s*(?:اشخاص|شخص|ركاب|راكب|نفر|افراد)/u.exec(text)?.[1];
  if (party) slots.PARTY_SIZE = party;
  const quantity = /(?:^|\s)(\d{1,2})\s*(?:حبه|حبات|قطع|قطعه|وجبات|وجبه|برجر|بيتزا)(?=\s|$)/u.exec(text)?.[1];
  if (quantity && !party) slots.QUANTITY = quantity;
  if (hit.kind === "FOOD") slots.ITEM = /(برجر|بيتزا|شاورما|وجبه|سندويش|مشاوي|كبسه|منسف)/u.exec(text)?.[1] ?? "اكل";
  const quoteOnly = QUOTE.test(text);
  return { kind: hit.kind, capabilities: quoteOnly ? ["READ", ...ORDER[hit.kind]] : ORDER[hit.kind], slots, serviceOnly: hit.serviceOnly, quoteOnly };
}

export type ConnectMatch = {
  partnerId: string;
  businessName: string;
  kindLabel: string;
  capability: ConnectCapability;
  via: "TOOL" | "MANUAL_LINK" | "WEBSITE";
  /** Inputs this business needs that the message did not say. */
  missing: { slot: ConnectSlot; label: string }[];
};

/** Pure ranking over profiles: hint match first, then fewer missing inputs, then name. */
export function matchProfiles(intent: ConnectIntent, profiles: readonly ConnectCapabilityProfile[], limit = 5): ConnectMatch[] {
  const said = new Set<ConnectSlot>([...(Object.keys(intent.slots) as ConnectSlot[]), "DETAILS"]);
  const candidates = profiles.flatMap((profile) => {
    const offer = intent.capabilities.map((capability) => profile.offers.find((item) => item.capability === capability)).find(Boolean);
    if (!offer) return [];
    const missing = offer.requiredInputs.filter((slot) => !said.has(slot)).map((slot) => ({ slot, label: SLOT_LABELS[slot] }));
    return [{ profile, offer, missing, hinted: profile.kindHint.kind === intent.kind }];
  });
  const hinted = candidates.filter((entry) => entry.hinted);
  // A matching kind exists: only those. Otherwise only businesses of unknown kind, never another
  // known kind (a restaurant's booking tool is not a ride).
  const pool = hinted.length ? hinted : candidates.filter((entry) => entry.profile.kindHint.kind === "OTHER" || entry.profile.kindHint.kind === "SERVICE");
  return pool
    .sort((a, b) => a.missing.length - b.missing.length || a.profile.businessName.localeCompare(b.profile.businessName, "ar"))
    .slice(0, limit)
    .map(({ profile, offer, missing }) => ({ partnerId: profile.partnerId, businessName: profile.businessName, kindLabel: profile.kindHint.label, capability: offer.capability, via: offer.via, missing }));
}

export type ConnectRouting =
  | { status: "MATCHED"; intent: ConnectIntent; matches: ConnectMatch[] }
  | { status: "NO_MATCH"; intent: ConnectIntent };

/** The market's businesses that can serve this request, for this customer. Reads only. */
export async function routeConnectIntent(input: { marketId: string; message: string }): Promise<ConnectRouting | undefined> {
  const intent = connectIntentOf(input.message);
  if (!intent) return undefined;
  const matches = matchProfiles(intent, await openConnectProfiles(input.marketId));
  return matches.length ? { status: "MATCHED", intent, matches } : { status: "NO_MATCH", intent };
}

/** The market's connected businesses a customer may be offered now. */
export async function openConnectProfiles(marketId: string): Promise<ConnectCapabilityProfile[]> {
  // Item 5 (DINAR_PARTNER_REGISTRY): passenger transport only once its licence and insurance were verified.
  const profiles = await withRideAccreditation(await marketCapabilityProfiles(marketId, 200, "CUSTOMER"));
  const open: ConnectCapabilityProfile[] = [];
  const pausedByOwner = new Map<string, boolean>();
  for (const profile of profiles) {
    // G7: Jassim's own drivers are the last route, offered after the connected businesses.
    if (isJassimDriversPartner(profile.partnerId)) continue;
    if (!pausedByOwner.has(profile.ownerUserId)) pausedByOwner.set(profile.ownerUserId, !(await connectAccess(profile.ownerUserId, { id: marketId })).allowed);
    if (!pausedByOwner.get(profile.ownerUserId)) open.push(profile);
  }
  return open;
}

/**
 * G5: a service a person names explicitly («اطلب من <النشاط>: ابي تركيب الغسالة»): installation, repair,
 * cleaning, moving. Not part of the general router: a free «ابي فني» stays with the services board.
 */
const SERVICE = /(?:^|\s)(?:تركيب|ركب|يركب|تركيبه|صيانه|تصليح|صلح|يصلح|فك|تنظيف|نقل\s+عفش|فني|سباك|كهربائي|نجار|دهان)(?:\s|$)/u;
export function serviceIntentOf(message: string): ConnectIntent | undefined {
  const text = fold(message);
  if (!SERVICE.test(text)) return undefined;
  const slots: Partial<Record<ConnectSlot, string>> = {};
  const time = /(?:^|\s)(الحين|الان|اليوم|بكره|بكرا|الليله|الساعه\s+\d{1,2}(?::\d{2})?)(?=\s|$)/u.exec(text)?.[1];
  if (time) slots.TIME = time.trim();
  return { kind: "SERVICE", capabilities: ORDER.SERVICE, slots, serviceOnly: true, quoteOnly: QUOTE.test(text) };
}
