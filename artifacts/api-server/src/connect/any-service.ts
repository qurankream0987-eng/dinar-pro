/**
 * Jassim Connect: any service of any connected business (owner decision 2026-12-26,
 * DINAR_CONNECT_ANY_SERVICE, off by default). The router used to read five kinds of request (a ride, a
 * delivery, food, a booking, a repair). Here a business is served for whatever it opened to customers:
 *
 *   - suggested when the request names a service the business itself registered («أبي غسيل سجاد»);
 *   - asked by name for anything («اطلب من <النشاط>: …», «اسأل <النشاط>: …»), with each value its own
 *     system requires asked for one at a time and kept for 30 minutes;
 *   - a read is answered from its system; an order, a booking or a cancellation becomes the existing
 *     confirmation card. Nothing is sent before the person confirms, and paying stays at the store.
 *
 * Fixed code chooses the tool and fills its arguments; the binding law (approval, verified binding,
 * granted capability, opened to customers, live mode, rate limit) decides every call as before.
 */
import { and, eq, inArray } from "drizzle-orm";
import { connectIntegrations, db } from "@workspace/db";
import { foldArabicLetters, normalizeDigits } from "../ai/arabic-normalization";
import { savedOrderDetails } from "../lib/order-preferences";
import { callConnectTool, type ToolCallResult } from "./api-connector";
import { capabilityMutates, type ConnectCapability } from "./binding";
import { SLOT_LABELS, slotOf, type ConnectCapabilityProfile, type ConnectSlot } from "./capability-profile";
import { connectIntentOf, matchProfiles, openConnectProfiles, serviceIntentOf, type ConnectIntent, type ConnectMatch } from "./intent-router";
import type { ConnectNetwork } from "./network";
import type { ConnectMarket } from "./partners";
import { isPickCancel, OTHER_REQUEST, savedArguments } from "./pick";
import { argumentsFor, customerToolsOf, quoteLine } from "./request-flow";
import { flattenSchema } from "./schema-shape";
import { rankTools } from "./tool-router";

export function anyServiceEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_ANY_SERVICE?.trim().toLowerCase() === "true";
}

const fold = (message: string) =>
  foldArabicLetters(normalizeDigits(message)).replace(/ة/g, "ه").replace(/[؟?!.،,؛;«»"()]/gu, " ").replace(/\s+/g, " ").trim().toLowerCase();

// ─── Suggesting a business for a service it registered ──────────────────────────────────────────────

const WANTS = /^(?:(?:يا\s+)?جاسم\s+)?(?:(?:لو\s+سمحت|من\s+فضلك|ممكن)\s+)?(?:ابي|ابغي|ابغى|اريد|بدي|ودي|احتاج|محتاج|احجز|احجزلي|اطلب|اطلبلي|سجلني|اشترك|من\s+يقدم|مين\s+بقدم)(?:\s|$)/u;
/** Words that name no service on their own. */
const GENERIC = new Set(["خدمه", "خدمات", "شركه", "مؤسسه", "موسسه", "مركز", "محل", "محلات", "مكتب", "نشاط", "حجز", "احجز", "احجزلي", "طلب", "اطلب", "اطلبلي", "موعد", "عند", "الي", "الى", "من", "في", "لي", "مع", "علي", "على", "ابي", "ابغي", "ابغى", "اريد", "بدي", "ودي", "احتاج", "محتاج", "جاسم", "ربط", "يدوي", "اليوم", "بكره", "بكرا", "غدا", "الان", "الحين", "سجلني", "اشترك", "و", "يا"]);
const words = (text: string) => [...new Set(fold(text).split(" ").map((word) => word.replace(/^(?:و?ال|لل)(?=.{3,})/u, "")).filter((word) => word.length >= 2 && !GENERIC.has(word) && !/^\d+$/u.test(word)))];
const same = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

/** Pure: the request names all of this service («أبي غسيل سجاد» ~ «غسيل السجاد»), not only its object. */
export function namesService(message: string, service: string): boolean {
  const wanted = words(message);
  const offered = words(service);
  return offered.length > 0 && offered.every((word) => wanted.some((said) => same(said, word)));
}

/** The connected businesses that registered the service the person asks for. Reads only. */
export async function suggestedServices(marketId: string, message: string): Promise<ConnectMatch[]> {
  if (!anyServiceEnabled() || !WANTS.test(fold(message))) return [];
  const profiles = (await openConnectProfiles(marketId)).filter((profile) => profile.offers.some((offer) => ["CREATE", "BOOK", "SCHEDULE"].includes(offer.capability)));
  if (!profiles.length) return [];
  const names = await db.select({ partnerId: connectIntegrations.partnerId, name: connectIntegrations.name }).from(connectIntegrations)
    .where(and(inArray(connectIntegrations.partnerId, profiles.map((profile) => profile.partnerId)), eq(connectIntegrations.status, "APPROVED"), eq(connectIntegrations.lifecycle, "VERIFIED")));
  const named = profiles.filter((profile) => namesService(message, profile.businessName) || names.some((row) => row.partnerId === profile.partnerId && namesService(message, row.name)));
  // The registered name decided the match, so the kind hint must not drop one of them.
  return matchProfiles(intentFor(message), named.map((profile): ConnectCapabilityProfile => ({ ...profile, kindHint: { ...profile.kindHint, kind: "OTHER" } })));
}

// ─── One request to a business the person named ─────────────────────────────────────────────────────

export type ServiceState = {
  kind: "CONNECT_SERVICE";
  step: "ASKING" | "DONE";
  businessName: string;
  request: string;
  /** «اسأل …»: only a read may answer. */
  readOnly: boolean;
  answers: Record<string, string | number | boolean>;
  asking?: { argument: string; label: string };
};
export type ServiceOutcome =
  | { status: "ASK"; state: ServiceState; label: string; values?: string[] }
  | { status: "ANSWER"; businessName: string; lines: string[] }
  | { status: "CONFIRM"; state: ServiceState; quote: unknown | null; call: Extract<ToolCallResult, { status: "CONFIRMATION_REQUIRED" }> }
  | { status: "NOT_OFFERED"; businessName: string; readOnly: boolean }
  | { status: "TOO_COMPLEX"; businessName: string }
  | { status: "NO_ANSWER"; businessName: string }
  | { status: "REFUSED"; businessName: string; refusal: string };

const NAMED = /^\s*(?:(?:يا\s+)?جاسم\s+)?(اطلب\s+من|احجز\s+(?:لي\s+)?(?:عند|من|في)|اس[أا]ل|استعلم\s+من)\s+(.{1,80}?)\s*[:：]\s*([\s\S]{2,500})$/u;
export function parseServiceRequest(message: string): { businessName: string; request: string; readOnly: boolean } | undefined {
  const match = NAMED.exec(message.trim());
  if (!match) return undefined;
  const verb = foldArabicLetters(match[1]!);
  const request = match[3]!.trim();
  return { businessName: match[2]!.trim().replace(/^«|»$/gu, ""), request: verb.startsWith("احجز") && !/احجز|حجز/u.test(request) ? `احجز ${request}` : request, readOnly: /^(?:اسال|استعلم)/u.test(verb) };
}

/** What the person asked, as a known kind when it is one, otherwise as a plain service. */
function intentFor(request: string): ConnectIntent {
  const known = connectIntentOf(request) ?? serviceIntentOf(request);
  if (known) return known;
  const text = fold(request);
  const slots: Partial<Record<ConnectSlot, string>> = {};
  const time = /(?:^|\s)(الحين|الان|اليوم|بكره|بكرا|غدا|الليله|الساعه\s+\d{1,2}(?::\d{2})?(?:\s*(?:الصبح|العصر|المغرب|مساء|صباحا))?)(?=\s|$)/u.exec(text)?.[1];
  if (time) slots.TIME = time;
  const party = /(\d{1,2})\s*(?:اشخاص|شخص|نفر|افراد)/u.exec(text)?.[1];
  if (party) slots.PARTY_SIZE = party;
  const item = words(request).join(" ").slice(0, 120);
  if (item) slots.ITEM = item;
  return { kind: "SERVICE", capabilities: /(?:^|\s)(?:احجز|احجزلي|حجز|موعد)(?:\s|$)/u.test(text) ? ["BOOK", "SCHEDULE", "CREATE"] : ["CREATE", "BOOK", "SCHEDULE"], slots, serviceOnly: true, quoteOnly: false };
}

const READS: ConnectCapability[] = ["READ", "SEARCH", "TRACK", "OBSERVE", "DISCOVER"];
/** Paying and refunds belong to the store's own page, never to a chat request. */
const CHAT_WRITES: ConnectCapability[] = ["CREATE", "BOOK", "SCHEDULE", "UPDATE", "CANCEL", "MESSAGE"];
const CANCELS = /(?:^|\s)(?:الغ|الغي|الغاء|الغاء)(?:\s|$)/u;
const ASKS = /[؟?]\s*$|^(?:كم|هل|متي|متى|وين|اين|شو|وش|ما)\s/u;

const COMMON: [RegExp, string][] = [[/level|grade/i, "المستوى"], [/(?:^|_)type$|Type$|category|kind/i, "النوع"], [/size/i, "المقاس"], [/colou?r/i, "اللون"], [/duration|period|months?|nights?/i, "المدة"], [/plan|package/i, "الباقة"], [/age/i, "العمر"], [/gender/i, "الجنس"], [/branch/i, "الفرع"], [/member/i, "رقم العضوية"], [/weight/i, "الوزن"]];
/** The words for one argument of the store's own system. */
function labelOf(argument: string): string {
  if (/phone|mobile|tel/i.test(argument)) return "رقم هاتفك";
  if (/e-?mail/i.test(argument)) return "بريدك الإلكتروني";
  if (/(?:^|_)(?:(?:full|customer|client|guest|first|last)_?)?name$/i.test(argument)) return "اسمك";
  if (/date|day/i.test(argument)) return "التاريخ (مثل 2027-01-15 أو «بكرة»)";
  if (/(?:booking|order|reservation|appointment|tracking|reference)_?(?:id|number|no|ref|code)?$/i.test(argument) && slotOf(argument) !== "TIME") return "رقم الطلب أو الحجز";
  const common = COMMON.find(([pattern]) => pattern.test(argument))?.[1];
  if (common) return common;
  const slot = slotOf(argument);
  return slot ? SLOT_LABELS[slot] : argument.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").slice(0, 40);
}

/** «بكرة» → the market's calendar date; an ISO date stays; anything else is undefined. Pure. */
export function calendarDate(said: string, now = new Date(), timeZone = "Asia/Amman"): string | undefined {
  const text = fold(said);
  const offset = /(?:^|\s)بعد\s+(?:بكره|بكرا|غد)(?:\s|$)/u.test(text) ? 2 : /(?:^|\s)(?:بكره|بكرا|غدا)(?:\s|$)/u.test(text) ? 1 : /(?:^|\s)(?:اليوم|الليله|الحين|الان)(?:\s|$)/u.test(text) ? 0 : undefined;
  if (offset !== undefined) return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now.getTime() + offset * 86_400_000));
  const iso = /(?:^|\s)(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?=\s|$)/u.exec(normalizeDigits(said));
  if (!iso) return undefined;
  const value = `${iso[1]}-${iso[2]!.padStart(2, "0")}-${iso[3]!.padStart(2, "0")}`;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? undefined : value;
}

const isDate = (argument: string) => /date|(?:^|_)day$/i.test(argument) && !/time/i.test(argument);
const PHONE = /(?:\+|00)?\d(?:[\s-]?\d){7,14}/u;
/** A secret is not the customer's to give, and nobody writes coordinates by hand. */
const NOT_ASKED = /pass(?:word|code)|secret|token|api_?key|cvv|card|iban|latitude|longitude|(?:^|_)(?:lat|lng|lon)$/i;
type Spec = { type?: string; enum?: unknown[] };

/** Pure: the person's words as the value one argument accepts; undefined when they do not fit. */
export function valueFor(argument: string, spec: Spec | undefined, said: string): string | number | boolean | undefined {
  const text = said.trim();
  if (spec?.enum?.length) return spec.enum.find((value): value is string | number | boolean => ["string", "number", "boolean"].includes(typeof value) && fold(String(value)) === fold(text));
  if (spec?.type === "boolean") return /^(?:نعم|اي|ايوه|اكيد|yes)$/u.test(fold(text)) ? true : /^(?:لا|كلا|no)$/u.test(fold(text)) ? false : undefined;
  if (spec?.type === "integer" || spec?.type === "number") {
    const found = /-?\d+(?:\.\d+)?/u.exec(normalizeDigits(text))?.[0];
    const number = Number(found);
    return found !== undefined && Number.isFinite(number) && (spec.type === "number" || Number.isInteger(number)) ? number : undefined;
  }
  if (/phone|mobile|tel/i.test(argument)) return PHONE.exec(normalizeDigits(text))?.[0].replace(/[\s-]/g, "");
  if (/e-?mail/i.test(argument)) return /[^\s@]+@[^\s@]+\.[^\s@]+/u.exec(text)?.[0];
  if (isDate(argument)) return calendarDate(text);
  return text.slice(0, 300) || undefined;
}

/** The store's own fields and values, flattened and bounded; shown as its words, never as instructions. */
export function answerLines(data: unknown): string[] {
  const scalar = (value: unknown) => (typeof value === "string" || typeof value === "number" || typeof value === "boolean") && String(value).trim()
    ? (value === true ? "نعم" : value === false ? "لا" : String(value).replace(/https?:\/\/\S+/giu, "").replace(/\s+/g, " ").trim().slice(0, 120)) || undefined : undefined;
  const one = (value: unknown): string | undefined => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return scalar(value);
    const parts = Object.entries(value as Record<string, unknown>).flatMap(([key, item]) => {
      const shown = scalar(item);
      return shown === undefined ? [] : [`${FIELD[key.toLowerCase()] ?? key.replace(/_/g, " ").slice(0, 30)}: ${shown}`];
    });
    return parts.length ? parts.slice(0, 8).join("، ") : undefined;
  };
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const list = Object.values(data as Record<string, unknown>).find((value): value is unknown[] => Array.isArray(value) && value.length > 0);
    return [one(data), ...(list ?? []).slice(0, 6).map(one)].filter((line): line is string => Boolean(line));
  }
  return (Array.isArray(data) ? data.slice(0, 6).map(one) : [scalar(data)]).filter((line): line is string => Boolean(line));
}
const FIELD: Record<string, string> = { price: "السعر", amount: "المبلغ", total: "المجموع", currency: "العملة", status: "الحالة", state: "الحالة", eta: "المدة", duration: "المدة", name: "الاسم", title: "الاسم", date: "التاريخ", time: "الوقت", available: "متاح", balance: "الرصيد", description: "الوصف", quantity: "الكمية", phone: "الهاتف", address: "العنوان" };

/** The next step of one request. Undefined when no open business has this exact name. */
export async function advanceService(input: { actorId: string; market: ConnectMarket; state: ServiceState; network?: ConnectNetwork; live?: boolean }): Promise<ServiceOutcome | undefined> {
  const { state, market, actorId } = input;
  const profile = (await openConnectProfiles(market.id)).find((item) => fold(item.businessName) === fold(state.businessName));
  if (!profile) return undefined;
  const businessName = profile.businessName;
  const text = fold(state.request);
  const all = await customerToolsOf(profile.partnerId);
  const reads = all.filter((tool) => READS.includes(tool.capability));
  const writes = all.filter((tool) => CHAT_WRITES.includes(tool.capability) && (CANCELS.test(text) ? tool.capability === "CANCEL" : tool.capability !== "CANCEL"));
  const intent = intentFor(state.request);
  const best = <T extends (typeof all)[number]>(tools: T[]) => rankTools(state.request, tools)[0]?.tool;
  const preferred = intent.capabilities.map((capability) => writes.find((tool) => tool.capability === capability)).find(Boolean);
  const wantsRead = state.readOnly || (ASKS.test(state.request.trim()) && reads.length > 0);
  const tool = wantsRead ? best(reads) ?? reads[0] : CANCELS.test(text) ? writes[0] : best(writes.filter((item) => intent.capabilities.includes(item.capability))) ?? preferred ?? best(writes);
  if (!tool) return { status: "NOT_OFFERED", businessName, readOnly: state.readOnly };

  const shape = flattenSchema(tool.schema);
  const properties = shape.schema.properties as Record<string, Spec>;
  const known: Record<string, unknown> = savedArguments(shape.schema, await savedOrderDetails(actorId));
  const phone = PHONE.exec(normalizeDigits(state.request))?.[0].replace(/[\s-]/g, "");
  for (const [name, spec] of Object.entries(properties)) {
    if (phone && /phone|mobile|tel/i.test(name) && (!spec?.type || spec.type === "string")) known[name] = phone;
    if (isDate(name)) {
      const date = calendarDate(state.request);
      if (date) known[name] = date;
    }
  }
  Object.assign(known, state.answers);
  const filled = argumentsFor(shape.schema, intent.slots, state.request, known);
  // A word like «بكرة» is not a date for the store's system: it is resolved above or asked for.
  for (const name of Object.keys(filled.args)) if (isDate(name) && known[name] === undefined) {
    delete filled.args[name];
    if (shape.schema.required.includes(name)) filled.missing.push({ argument: name, slot: "TIME" });
  }
  const next = filled.missing[0];
  if (next) {
    const spec = properties[next.argument];
    if (spec?.type === "object" || spec?.type === "array" || NOT_ASKED.test(next.argument)) return { status: "TOO_COMPLEX", businessName };
    const label = labelOf(next.argument);
    const values = spec?.enum?.length ? spec.enum.map(String).slice(0, 8) : spec?.type === "boolean" ? ["نعم", "لا"] : undefined;
    return { status: "ASK", state: { ...state, businessName, step: "ASKING", asking: { argument: next.argument, label } }, label, ...(values ? { values } : {}) };
  }
  const call = (item: typeof tool, args: Record<string, unknown>) => callConnectTool({ actorId, market, integrationId: item.integrationId, toolName: item.name, arguments: args, network: input.network, live: input.live });
  if (!capabilityMutates(tool.capability)) {
    const result = await call(tool, shape.nest(filled.args)).catch(() => null);
    if (!result) return { status: "NO_ANSWER", businessName };
    if (result.status !== "EXECUTED") return { status: "REFUSED", businessName, refusal: result.status === "REFUSED" ? result.refusal : "UNEXPECTED" };
    const lines = answerLines(result.result.data);
    return lines.length ? { status: "ANSWER", businessName, lines } : { status: "NO_ANSWER", businessName };
  }
  // The business's own quote, when a read it opened can be asked with what is already known.
  let quote: unknown | null = null;
  const reader = CANCELS.test(text) ? undefined : reads.find((item) => item.capability === "READ" && item.integrationId === tool.integrationId);
  if (reader) {
    const asked = flattenSchema(reader.schema);
    const read = argumentsFor(asked.schema, intent.slots, state.request, filled.args);
    if (!read.missing.length) {
      const result = await call(reader, asked.nest(read.args)).catch(() => null);
      if (result?.status === "EXECUTED" && result.access === "READ" && quoteLine(result.result.data)) quote = result.result.data;
    }
  }
  const outcome = await call(tool, shape.nest(filled.args));
  if (outcome.status === "CONFIRMATION_REQUIRED") return { status: "CONFIRM", state: { ...state, step: "DONE", asking: undefined }, quote, call: outcome };
  return { status: "REFUSED", businessName, refusal: outcome.status === "REFUSED" ? outcome.refusal : "UNEXPECTED" };
}

/** The person's answer to the one value asked for; the same question again when it does not fit. */
export async function answerService(input: { actorId: string; market: ConnectMarket; state: ServiceState; message: string; network?: ConnectNetwork }): Promise<ServiceOutcome | "CANCELLED" | "NOT_AN_ANSWER" | undefined> {
  const { state, message } = input;
  if (!state.asking) return "NOT_AN_ANSWER";
  if (isPickCancel(message)) return "CANCELLED";
  const said = message.trim();
  if (!said || said.length > 300 || /[؟?]\s*$/u.test(said) || OTHER_REQUEST.test(foldArabicLetters(said)) || parseServiceRequest(said) || connectIntentOf(said)?.kind === "RIDE") return "NOT_AN_ANSWER";
  const profile = (await openConnectProfiles(input.market.id)).find((item) => item.businessName === state.businessName);
  const argument = state.asking.argument;
  const spec = profile ? (await customerToolsOf(profile.partnerId)).map((tool) => flattenSchema(tool.schema).schema.properties[argument]).find(Boolean) : undefined;
  const value = valueFor(argument, spec, said.startsWith(`${state.asking.label}:`) ? said.slice(state.asking.label.length + 1) : said);
  return advanceService({ ...input, state: value === undefined ? state : { ...state, answers: { ...state.answers, [argument]: value } } });
}
