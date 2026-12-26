/**
 * Connect shopping P1 (DINAR_CONNECT_PICK): «اختر هذا» on a Connect card, or «أريد الثاني» in words,
 * starts the order with that product.
 *
 *   - The product is the card the person was shown (the conversation's own CONNECT result set), read
 *     again from the store's published offer; nothing comes from model text.
 *   - A verified store that opened an order tool gets the existing G3 path: arguments are filled by
 *     fixed code from the offer and the person's answers; a missing one is asked for, one at a time,
 *     and kept for 30 minutes; then the Stage 3 confirmation card. Nothing reaches the store before
 *     the person confirms, and a receipt is only what the store answers.
 *   - A store without an order tool, or an unverified one, keeps its own checkout: the card's link
 *     (and the buy-window basket when DINAR_CONNECT_BUY_WINDOW is on).
 */
import { savedOrderDetails, type SavedOrderDetails } from "../lib/order-preferences";
import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { aiResultSets, businessProfiles, connectIntegrations, connectOffers, connectPartners, db } from "@workspace/db";
import { UniversalCardsPayloadSchema, type UniversalCard } from "@workspace/api-zod/connect";
import { findOrdinalMentions, foldArabicLetters, normalizeDigits } from "../ai/arabic-normalization";
import { parseCommandNumbers } from "../ai/action-foundation";
import { callConnectTool, type ToolCallResult } from "./api-connector";
import { SLOT_LABELS, slotOf } from "./capability-profile";
import { argumentsFor, customerToolsOf } from "./request-flow";
import { isPublicCatalogCard } from "./public-catalog";
import type { ConnectMarket } from "./partners";
import { flattenSchema } from "./schema-shape";
import { choicesLine, chosenValue, connectVariantsEnabled, optionArgument } from "./variants";
import { connectOrderSummaryEnabled, type SummaryLine } from "./order-summary";

export function connectPickEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_PICK?.trim().toLowerCase() === "true";
}

export function connectMultiItemEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_MULTI_ITEM?.trim().toLowerCase() === "true";
}

export const PICK_TTL_MS = 30 * 60_000;

export type PickState = {
  kind: "CONNECT_PICK";
  step: "ASKING" | "DONE";
  sourceResultSetId: string;
  offerId: string;
  quantity: number;
  /** Values the person gave, by tool argument name. */
  answers: Record<string, string | number>;
  /** P2: the store's own choices the person made, by option name («المقاس» → «M»). */
  choices?: Record<string, string>;
  /** One question at a time: a tool argument, or (P2) one of the store's options. */
  asking?: { argument?: string; option?: string; item?: number; label: string };
  /** P4: several products of one store in one order (each with its own quantity and choices). */
  items?: { offerId: string; quantity: number; choices?: Record<string, string> }[];
};

const VERB = /^(?:جاسم\s+)?(?:اختر|اختار|اريد|اريده|ابي|ابغي|ابغا|ابغي|بدي|خذ|اخذ|اطلب|اطلبلي|ودي|حاب|عطني|اعطني)(?:\s|$)/u;

/**
 * «اختر رقم 2»، «أريد الثاني»، «ابي قطعتين من الأول»، «أريد الأول والثالث» (ordinals, P4). Undefined
 * when the words name no position.
 */
export function parsePick(message: string): { ordinal: number; ordinals: number[]; quantity: number } | undefined {
  const text = foldArabicLetters(normalizeDigits(message)).replace(/[؟?!.،,؛;:()«»"']+/g, " ").replace(/\s+/g, " ").trim();
  if (!VERB.test(text) || text.length > 120) return undefined;
  if (/(?:سله|سلة|السله|السلة|للسله|للسلة)/u.test(text)) return undefined;
  const parsed = parseCommandNumbers(text);
  if (!parsed.ordinal || parsed.price !== undefined) return undefined;
  const quantity = parsed.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) return undefined;
  const mentioned = findOrdinalMentions(text).flatMap((reference) => (reference.kind === "INDEX" ? [reference.index + 1] : []));
  const ordinals = [...new Set(mentioned.length > 1 ? mentioned : [parsed.ordinal])].filter((value) => value >= 1 && value <= 12).slice(0, 6);
  return { ordinal: parsed.ordinal, ordinals: ordinals.length ? ordinals : [parsed.ordinal], quantity };
}

export function isPickCancel(message: string) {
  return /^(?:الغاء|الغ|الغي|الغيه|الغاء الطلب|لا اريد|ما ابي|ما بدي|خلاص|توقف)(?:\s|$)/u.test(foldArabicLetters(message.trim()));
}

/** A message that is clearly another request, never an answer to the question asked. */
export const OTHER_REQUEST = /^(?:جاسم\s+)?(?:ابحث|دور|فتش|اعرض|ورني|اربط|تحقق|اطلب من|وين|متاجر|مدفوعات|نبهني|بيع|انشر|اضف)(?:\s|$)/u;

export type PickRow = { id: string; query: Record<string, unknown> };

/** The conversation's latest live result set (any kind); a pick only follows a Connect one. */
export async function latestResultSet(conversationId: string, marketId: string): Promise<PickRow | undefined> {
  const [row] = await db
    .select({ id: aiResultSets.id, query: aiResultSets.query })
    .from(aiResultSets)
    .where(and(eq(aiResultSets.conversationId, conversationId), eq(aiResultSets.marketId, marketId), or(isNull(aiResultSets.expiresAt), gt(aiResultSets.expiresAt, new Date()))))
    .orderBy(desc(aiResultSets.createdAt))
    .limit(1);
  return row;
}

async function resultSetIn(conversationId: string, marketId: string, id: string) {
  const [row] = await db
    .select({ id: aiResultSets.id, query: aiResultSets.query })
    .from(aiResultSets)
    .where(and(eq(aiResultSets.id, id), eq(aiResultSets.conversationId, conversationId), eq(aiResultSets.marketId, marketId), or(isNull(aiResultSets.expiresAt), gt(aiResultSets.expiresAt, new Date()))));
  return row;
}

/** The Connect cards a pick refers to: the latest search, or the one a pending pick came from. */
export async function pickSource(conversationId: string, marketId: string, latest: PickRow) {
  const row = latest.query.kind === "CONNECT" ? latest : latest.query.kind === "CONNECT_PICK" ? await resultSetIn(conversationId, marketId, String(latest.query.sourceResultSetId)) : undefined;
  if (!row || row.query.kind !== "CONNECT") return undefined;
  const parsed = UniversalCardsPayloadSchema.safeParse(row.query.universalCards);
  return parsed.success ? { resultSetId: row.id, cards: parsed.data.cards } : undefined;
}

export type PickOutcome =
  | { status: "UNAVAILABLE" }
  | { status: "STORE_CHECKOUT"; cards: UniversalCard[]; businessName: string | null }
  | { status: "MANY_STORES" }
  | { status: "ONE_PER_ORDER"; businessName: string }
  | { status: "ASK"; state: PickState; businessName: string; title: string; label: string; values?: string[] }
  | { status: "CONFIRM"; state: PickState; businessName: string; title: string; quantity: number; lines: { title: string; quantity: number }[]; call: Extract<ToolCallResult, { status: "CONFIRMATION_REQUIRED" }>; summary?: { lines: SummaryLine[]; quote: unknown | null } }
  | { status: "REFUSED"; businessName: string; refusal: string };

/** The published offer behind an approved card, in the person's market, as the store states it now. */
export async function liveOffer(marketId: string, offerId: string) {
  const [row] = await db
    .select({ offer: connectOffers, partnerId: connectPartners.id, businessName: businessProfiles.displayName })
    .from(connectOffers)
    .innerJoin(connectPartners, eq(connectPartners.id, connectOffers.partnerId))
    .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
    .innerJoin(connectIntegrations, eq(connectIntegrations.id, connectOffers.integrationId))
    .where(and(eq(connectOffers.id, offerId), eq(connectOffers.status, "PUBLISHED"), eq(connectPartners.marketId, marketId), eq(connectPartners.status, "APPROVED"), eq(connectIntegrations.status, "APPROVED")));
  return row;
}

const ID_LIKE = /(?:^|_)(?:id|sku|code|ref)$|(?:Id|ID|Sku|SKU|Code|Ref)$/;

/** Pure: what the offer itself says for each argument of the store's order tool. */
export function offerArguments(properties: Record<string, unknown>, offer: { externalId: string; title: string }, quantity: number) {
  const known: Record<string, string | number> = {};
  for (const name of Object.keys(properties)) {
    const slot = slotOf(name);
    if (slot === "ITEM") known[name] = ID_LIKE.test(name) ? offer.externalId : offer.title;
    else if (slot === "QUANTITY") known[name] = quantity;
  }
  return known;
}

/** Pure: the store's required contact and address arguments, from what the person saved for their orders. */
export function savedArguments(schema: { properties?: Record<string, { type?: string; enum?: unknown[] }>; required?: string[] }, saved: SavedOrderDetails | null): Record<string, string> {
  const known: Record<string, string> = {};
  if (!saved) return known;
  for (const name of schema.required ?? []) {
    const spec = schema.properties?.[name];
    if (spec?.enum || (spec?.type && spec.type !== "string")) continue;
    const slot = slotOf(name);
    const value = /phone|mobile/i.test(name) ? saved.phone
      : slot === "CONTACT" && /name/i.test(name) ? saved.name
        : slot === "DESTINATION" || slot === "LOCATION" ? (/city/i.test(name) ? saved.city : /area|district/i.test(name) ? saved.area : /lat|lng|lon/i.test(name) ? null : [saved.city, saved.area, saved.details].filter(Boolean).join("، "))
          : null;
    if (value) known[name] = value;
  }
  return known;
}

type PickItem = { offerId: string; quantity: number; choices?: Record<string, string> };
/** A single pick is one item; P4 (DINAR_CONNECT_MULTI_ITEM) carries several of one store. */
const itemsOf = (state: PickState): PickItem[] => (state.items?.length ? state.items : [{ offerId: state.offerId, quantity: state.quantity, choices: state.choices }]);

/** Pure (P4): the order tool's list argument (items/lines/products) whose entries are objects. */
export function lineItemsArgument(properties: Record<string, unknown>): { name: string; properties: Record<string, unknown>; required: string[] } | undefined {
  for (const [name, raw] of Object.entries(properties)) {
    const spec = raw as { type?: string; items?: { type?: string; properties?: Record<string, unknown>; required?: string[] } } | undefined;
    if (/^(?:items|lines|line_?items|products|order_?items|cart_?items)$/i.test(name) && spec?.type === "array" && spec.items?.type === "object" && spec.items.properties)
      return { name, properties: spec.items.properties, required: spec.items.required ?? [] };
  }
  return undefined;
}

async function proceed(actorId: string, market: ConnectMarket, state: PickState): Promise<PickOutcome> {
  const items = itemsOf(state);
  const lives = await Promise.all(items.map((item) => liveOffer(market.id, item.offerId)));
  if (lives.some((live) => !live)) return { status: "UNAVAILABLE" };
  const first = lives[0]!;
  if (lives.some((live) => live!.partnerId !== first.partnerId)) return { status: "MANY_STORES" };
  const tools = await customerToolsOf(first.partnerId);
  const preference = first.offer.kind === "SERVICE" ? (["BOOK", "SCHEDULE", "CREATE"] as const) : (["CREATE", "BOOK"] as const);
  const write = preference.map((capability) => tools.find((tool) => tool.capability === capability)).find(Boolean);
  if (!write) return { status: "UNAVAILABLE" };
  // P2: each of the store's own options is chosen first, one at a time, item by item.
  const variants = connectVariantsEnabled();
  for (const [index, item] of items.entries()) {
    const options = variants ? (lives[index]!.offer.options ?? []) : [];
    const open = options.find((option) => !item.choices?.[option.name]);
    if (open)
      return { status: "ASK", state: { ...state, step: "ASKING", asking: { option: open.name, ...(items.length > 1 ? { item: index } : {}), label: open.name } }, businessName: first.businessName, title: lives[index]!.offer.title, label: open.name, values: open.values };
  }
  const shape = flattenSchema(write.schema);
  const properties = shape.schema.properties;
  const withChoices = (target: Record<string, unknown>, into: Record<string, unknown>, index: number) => {
    for (const option of variants ? (lives[index]!.offer.options ?? []) : []) {
      const argument = optionArgument(target, option);
      if (argument) into[argument] = items[index]!.choices![option.name]!;
    }
    return into;
  };
  const known: Record<string, unknown> = {};
  if (items.length > 1) {
    // P4: one order with several products, only through the store's own list argument.
    const list = lineItemsArgument(properties);
    if (!list) return { status: "ONE_PER_ORDER", businessName: first.businessName };
    const entries = items.map((item, index) => withChoices(list.properties, offerArguments(list.properties, lives[index]!.offer, item.quantity), index));
    if (entries.some((entry) => list.required.some((name) => entry[name] === undefined))) return { status: "ONE_PER_ORDER", businessName: first.businessName };
    known[list.name] = entries;
  } else withChoices(properties, Object.assign(known, offerArguments(properties, first.offer, items[0]!.quantity)), 0);
  // What the person saved for their orders answers the store's required questions; the confirmation
  // card still shows every value before anything reaches the store.
  Object.assign(known, savedArguments(shape.schema, await savedOrderDetails(actorId)), state.answers);
  const lines: SummaryLine[] = items.map((item, index) => {
    const offer = lives[index]!.offer;
    const chosen = choicesLine(item.choices ?? {});
    return { title: offer.title, ...(chosen ? { choices: chosen } : {}), quantity: item.quantity, unit: offer.priceMinor !== null && offer.currencyCode && offer.minorUnitScale !== null ? { amountMinor: offer.priceMinor, currency: offer.currencyCode, scale: offer.minorUnitScale } : null };
  });
  const requestText = lines.map((line) => `${line.title} × ${line.quantity}${line.choices ? ` (${line.choices})` : ""}`).join("؛ ");
  const filled = argumentsFor(shape.schema, {}, requestText, known);
  const next = filled.missing[0];
  if (next) {
    const label = next.slot ? SLOT_LABELS[next.slot] : next.argument.slice(0, 40);
    return { status: "ASK", state: { ...state, step: "ASKING", asking: { argument: next.argument, label } }, businessName: first.businessName, title: lines.map((line) => line.title).join("، ").slice(0, 120), label };
  }
  // P3: the store's own quote, when it opened a read whose arguments are all known now.
  let quote: unknown | null = null;
  const summarize = connectOrderSummaryEnabled();
  const reader = summarize ? tools.find((tool) => tool.capability === "READ" && tool.integrationId === write.integrationId) : undefined;
  if (reader) {
    const asked = flattenSchema(reader.schema);
    const read = argumentsFor(asked.schema, {}, requestText, filled.args as Record<string, unknown>);
    if (!read.missing.length) {
      const result = await callConnectTool({ actorId, market, integrationId: reader.integrationId, toolName: reader.name, arguments: asked.nest(read.args) }).catch(() => null);
      if (result?.status === "EXECUTED" && result.access === "READ") quote = result.result.data;
    }
  }
  const call = await callConnectTool({ actorId, market, integrationId: write.integrationId, toolName: write.name, arguments: shape.nest(filled.args) });
  const done: PickState = { ...state, step: "DONE", asking: undefined };
  if (call.status === "CONFIRMATION_REQUIRED")
    return {
      status: "CONFIRM", state: done, businessName: first.businessName, title: first.offer.title, quantity: items[0]!.quantity, lines: lines.map(({ title, quantity }) => ({ title, quantity })), call,
      ...(summarize ? { summary: { lines, quote } } : {}),
    };
  return { status: "REFUSED", businessName: first.businessName, refusal: call.status === "REFUSED" ? call.refusal : "UNEXPECTED" };
}

/** A card the person chose: the store's own order tool when it has one, else the store's checkout. */
export async function startPick(input: { actorId: string; market: ConnectMarket; card: UniversalCard; quantity: number; sourceResultSetId: string }): Promise<PickOutcome> {
  if (isPublicCatalogCard(input.card.providerId)) return { status: "STORE_CHECKOUT", cards: [input.card], businessName: null };
  const live = await liveOffer(input.market.id, input.card.id);
  if (!live) return { status: "UNAVAILABLE" };
  const tools = await customerToolsOf(live.partnerId);
  if (!tools.some((tool) => ["CREATE", "BOOK", "SCHEDULE"].includes(tool.capability))) return { status: "STORE_CHECKOUT", cards: [input.card], businessName: live.businessName };
  return proceed(input.actorId, input.market, { kind: "CONNECT_PICK", step: "ASKING", sourceResultSetId: input.sourceResultSetId, offerId: live.offer.id, quantity: input.quantity, answers: {} });
}

/**
 * P4 (DINAR_CONNECT_MULTI_ITEM): «أريد الأول والثالث» — several cards of one store in one order. An
 * unverified store, or one without an order tool, keeps its own checkout (the buy-window basket).
 */
export async function startMultiPick(input: { actorId: string; market: ConnectMarket; cards: UniversalCard[]; sourceResultSetId: string }): Promise<PickOutcome> {
  const providers = new Set(input.cards.map((card) => card.providerId));
  if (providers.size > 1) return { status: "MANY_STORES" };
  if (input.cards.every((card) => isPublicCatalogCard(card.providerId))) return { status: "STORE_CHECKOUT", cards: input.cards, businessName: null };
  const lives = await Promise.all(input.cards.map((card) => liveOffer(input.market.id, card.id)));
  if (lives.some((live) => !live)) return { status: "UNAVAILABLE" };
  const tools = await customerToolsOf(lives[0]!.partnerId);
  if (!tools.some((tool) => ["CREATE", "BOOK", "SCHEDULE"].includes(tool.capability))) return { status: "STORE_CHECKOUT", cards: input.cards, businessName: lives[0]!.businessName };
  return proceed(input.actorId, input.market, {
    kind: "CONNECT_PICK", step: "ASKING", sourceResultSetId: input.sourceResultSetId, offerId: lives[0]!.offer.id, quantity: 1, answers: {},
    items: lives.map((live) => ({ offerId: live!.offer.id, quantity: 1 })),
  });
}

/** The person's answer to the one argument asked for; a number argument must be a number. */
export async function answerPick(input: { actorId: string; market: ConnectMarket; state: PickState; message: string }): Promise<PickOutcome | "NOT_AN_ANSWER"> {
  const asking = input.state.asking;
  if (!asking) return "NOT_AN_ANSWER";
  const text = input.message.trim();
  if (!text || text.length > 300 || OTHER_REQUEST.test(foldArabicLetters(text))) return "NOT_AN_ANSWER";
  const live = await liveOffer(input.market.id, input.state.offerId);
  if (!live) return { status: "UNAVAILABLE" };
  if (asking.option) {
    const items = itemsOf(input.state);
    const index = asking.item ?? 0;
    const target = items[index] ? await liveOffer(input.market.id, items[index]!.offerId) : undefined;
    const option = (target?.offer.options ?? []).find((item) => item.name === asking.option);
    const value = option ? chosenValue(option, text) : undefined;
    // Not one of the store's values: the same question again, never a guess.
    if (!value) return proceed(input.actorId, input.market, input.state);
    const next = items.map((item, at) => (at === index ? { ...item, choices: { ...item.choices, [asking.option!]: value } } : item));
    return proceed(input.actorId, input.market, input.state.items?.length ? { ...input.state, items: next } : { ...input.state, choices: next[0]!.choices });
  }
  if (!asking.argument) return "NOT_AN_ANSWER";
  const argument = asking.argument;
  const spec = (await customerToolsOf(live.partnerId)).map((item) => flattenSchema(item.schema).schema.properties[argument]).find(Boolean);
  let value: string | number = text;
  if (spec?.type === "integer" || spec?.type === "number") {
    const number = Number(normalizeDigits(text));
    if (!Number.isFinite(number) || (spec.type === "integer" && !Number.isInteger(number))) return "NOT_AN_ANSWER";
    value = number;
  } else if (spec?.enum && !spec.enum.includes(text)) return "NOT_AN_ANSWER";
  return proceed(input.actorId, input.market, { ...input.state, answers: { ...input.state.answers, [argument]: value } });
}
