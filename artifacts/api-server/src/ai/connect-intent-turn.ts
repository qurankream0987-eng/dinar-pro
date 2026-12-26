/**
 * Jassim Connect G2 in the one conversation: a request a connected business can serve is answered
 * with the businesses that offer it and what is still missing. Reads only: nothing is sent to any
 * business and no price is shown (G3 takes the request to an offer, a confirmation and a receipt).
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { aiUiBlocks, db, orders } from "@workspace/db";
import { randomUUID } from "node:crypto";
import { connectEnabled } from "../connect/access-gate";
import { routeConnectIntent, type ConnectIntentKind } from "../connect/intent-router";
import { SLOT_LABELS, type ConnectSlot } from "../connect/capability-profile";
import { executeServiceRequestTurn, executeServiceSuggestionTurn, useServiceNetwork } from "./connect-service-turn";
import type { ToolResult } from "./tool-registry";
import { savedPlace } from "../lib/my-place";
import { planDelivery, saidLine } from "../connect/delivery-fallback";
import { planOrderService, SERVICE_LABEL } from "../connect/order-services";
import { openRelayRequest, sendToBusiness } from "../connect/hidden-contact";
import { jassimDriversBusinessName, prizeToDeliver } from "../connect/jassim-drivers";
import { customerToolsOf, argumentsFor } from "../connect/request-flow";
import { callConnectTool } from "../connect/api-connector";
import { marketCapabilityProfiles } from "../connect/capability-profile";
import { connectTracking, parseRequestFrom, quoteLine, startConnectRequest } from "../connect/request-flow";
import type { ConnectMarket } from "../connect/partners";
import { deliveryIntent, normalizeDeliveryText } from "./delivery-turn";
import { foldArabicLetters } from "./arabic-normalization";
import { assertConnectTestDependencyInjection, type ConnectNetwork } from "../connect/network";

let injectedNetwork: ConnectNetwork | undefined;
/** Tests only (disposable DB): the network the chat's Connect requests and tracking use. */
export function setConnectRequestNetworkForTests(network: ConnectNetwork | undefined) {
  assertConnectTestDependencyInjection();
  injectedNetwork = network;
  useServiceNetwork(network);
}

type Turn = { tool: string; version: 1; result: ToolResult };

const KIND_NEED: Record<ConnectIntentKind, string> = {
  RIDE: "مشوار",
  DELIVERY: "توصيل",
  FOOD: "طلب طعام",
  BOOKING: "حجز موعد",
  SERVICE: "خدمة",
};
const VIA: Record<string, string> = { TOOL: "مربوط بنظامه", MANUAL_LINK: "عبر الربط اليدوي", WEBSITE: "من موقعه" };
const ASK: Record<string, string> = {
  ORIGIN: "من أين؟",
  DESTINATION: "إلى أين؟",
  TIME: "متى؟",
  PARTY_SIZE: "كم شخصًا؟",
  QUANTITY: "كم العدد؟",
  ITEM: "ماذا تطلب؟",
  LOCATION: "ما الموقع؟",
  CONTACT: "رقم للتواصل؟",
  DETAILS: "ما التفاصيل؟",
};

const advice = (prompt: string, options?: { label: string; message: string }[]): Turn => ({
  tool: "connectIntent",
  version: 1,
  result: { kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query: {}, listings: [], prompt, advice: { kind: "CLARIFICATION_REQUIRED", scope: "DINAR_INTERNAL", topic: "CONNECT", ...(options?.length ? { options } : {}) } } as ToolResult,
});

const SHARES_A_PLACE = /^(?:(?:يا\s+)?(?:جاسم|دينار)\s+)?(?:ارسل|ابعث|شارك)\s+(?:لي\s+)?(?:ال)?(?:موقع|عنوان)(?:ي|نا)?(?:\s|$)/u;
const TO_THE_OTHER_PARTY = /^(?:(?:يا\s+)?جاسم\s+)?(?:اسال|اسالي|راسل|كلم|قل|قول|اكتب|ابعث|ارسل)\s+(?:لي\s+)?(?:ال|لل)(?:بائع|بايع|تاجر|مشتري|زبون)(?:\s|$)/u;
/** The last card in this conversation is a purchase review («كيف تستلم؟»). */
async function purchaseOnScreen(conversationId?: string): Promise<boolean> {
  if (!conversationId) return false;
  const [latest] = await db.select({ payload: aiUiBlocks.payload }).from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, conversationId)).orderBy(desc(aiUiBlocks.createdAt)).limit(1);
  return (latest?.payload as { surface?: unknown } | undefined)?.surface === "PURCHASE_REVIEW";
}

/** In any market: the delivery step itself explains when the order belongs to another one. */
async function hasOpenOrder(buyerId: string): Promise<boolean> {
  const rows = await db.select({ id: orders.id }).from(orders).where(and(eq(orders.buyerId, buyerId), inArray(orders.status, ["CREATED", "ACCEPTED"]))).limit(1);
  return rows.length > 0;
}

export async function executeConnectIntentTurn(input: { marketId: string; message: string; actorId?: string; market?: ConnectMarket; conversationId?: string }): Promise<Turn | null> {
  if (!connectEnabled()) return null;
  // G3: «اطلب من <النشاط>: <الطلب>» and «وين طلبي من النشاطات».
  if (input.actorId && input.market) {
    // G7: «اطلب سائق جاسم: …» is a request to the market's Jassim-drivers business, through G3.
    const driverAsk = JASSIM_DRIVER_REQUEST.exec(input.message);
    if (driverAsk) {
      const name = await jassimDriversBusinessName(input.marketId);
      if (!name) return advice("لا يوجد سائق من سائقي جاسم متاح في سوقك الآن. لم أرسل شيئًا.");
      return executeConnectRequestTurn({ actorId: input.actorId, market: input.market, message: `اطلب من ${name}: ${driverAsk[1]!.trim()}` });
    }
    const prize = await executePrizeDeliveryTurn({ actorId: input.actorId, marketId: input.marketId, message: input.message });
    if (prize) return prize;
    // Any service of a business named exactly (DINAR_CONNECT_ANY_SERVICE); otherwise the path below.
    const service = await executeServiceRequestTurn({ actorId: input.actorId, market: input.market, message: input.message });
    if (service) return service;
    const g3 = await executeConnectRequestTurn({ actorId: input.actorId, market: input.market, message: input.message });
    if (g3) return g3;
    const g6 = await executeHiddenContactTurn({ actorId: input.actorId, market: input.market, message: input.message });
    if (g6) return g6;
    const g5 = await executeOrderServiceTurn({ actorId: input.actorId, marketId: input.marketId, message: input.message });
    if (g5) return g5;
  }
  // «اسأل البائع هل يوصل إلى إربد» is a message to that seller, whatever it asks about.
  // «أرسل موقعي للسائق», «أرسل موقع مطعمي إلى العميل»: sharing a place, not a parcel to carry.
  const plain = foldArabicLetters(input.message).trim();
  if (TO_THE_OTHER_PARTY.test(plain) || SHARES_A_PLACE.test(plain)) return null;
  // «أريد توصيل», «توصيل من البائع»: the delivery choice of the purchase on screen, or of an order
  // the buyer already has open here.
  if (input.actorId && deliveryIntent(normalizeDeliveryText(input.message)) && ((await purchaseOnScreen(input.conversationId)) || (await hasOpenOrder(input.actorId)))) return null;
  const suggested = input.actorId ? await executeServiceSuggestionTurn({ marketId: input.marketId, message: input.message }) : null;
  if (suggested) return suggested;
  const routing = await routeConnectIntent({ marketId: input.marketId, message: input.message });
  if (!routing) return executeDeliveryFallbackTurn(input);
  const need = KIND_NEED[routing.intent.kind];
  // G7: for a delivery, Jassim's own drivers come last, after every connected business.
  const drivers = routing.intent.kind === "DELIVERY" && input.actorId ? await jassimDriversBusinessName(input.marketId) : null;
  const driverOption = { label: "اطلب سائق جاسم", message: `اطلب سائق جاسم: ${input.message.trim().slice(0, 300)}` };
  if (routing.status === "NO_MATCH") {
    if (drivers) return advice(`لا يوجد في سوقك الآن نشاط مربوط يقدّم ${need}، لكن «${drivers}» متاحون. لن أرسل شيئًا قبل تأكيدك.`, [driverOption]);
    // «أبغى برجر» may be a product: the marketplace answers it.
    if (!routing.intent.serviceOnly) return null;
    return advice(`لا يوجد في سوقك الآن نشاط مربوط بجاسم كونكت يقدّم ${need}. لم أرسل طلبك لأي جهة، ولا أملك سعرًا له.`);
  }
  const said = Object.entries(routing.intent.slots).map(([slot, value]) => `${SLOT_LABELS[slot as ConnectSlot] ?? slot}: ${value}`);
  const lines = routing.matches.map((match, index) => {
    const missing = match.missing.length ? ` — ينقص: ${match.missing.map((item) => item.label).join("، ")}` : " — المعلومات كاملة";
    return `${index + 1}. ${match.businessName} (${match.kindLabel}، ${VIA[match.via] ?? ""})${missing}`;
  });
  const missingAll = [...new Set(routing.matches[0]!.missing.map((item) => item.slot))];
  const question = missingAll.length ? `\n${missingAll.map((slot) => ASK[slot]).join(" ")}` : "";
  const options = routing.matches.slice(0, 4).map((match) => ({ label: `اطلب من ${match.businessName.slice(0, 24)}`, message: `اطلب من ${match.businessName}: ${input.message.trim().slice(0, 300)}` }));
  if (drivers) {
    lines.push(`${lines.length + 1}. ${drivers} (سائقو جاسم)`);
    options.push(driverOption);
  }
  return advice(
    `هذه نشاطات مربوطة في سوقك تقدّم ${need}:\n${lines.join("\n")}${said.length ? `\nفهمت من طلبك: ${said.join("، ")}.` : ""}${question}\nالسعر والتنفيذ لدى النشاط نفسه، ولن أرسل شيئًا لأي نشاط قبل تأكيدك.`,
    options,
  );
}

// ─── G3: one request path ─────────────────────────────────────────────────────────────────────────

const TRACK = /^(?:جاسم\s+)?(?:وين|اين|تتبع|حاله)\s+(?:طلبي|طلباتي|مشواري|حجزي)\s+(?:من|عند|في)\s+(?:النشاطات|المحلات|كونكت|جاسم كونكت)$/u;

const REFUSALS: Record<string, string> = {
  LIVE_MODE_REQUIRED: "هذا النشاط لم يفعّل الطلبات الحقيقية بعد، فلم أرسل شيئًا.",
  RATE_LIMITED: "أرسلت طلبات كثيرة خلال الساعة الأخيرة. حاول بعد قليل.",
  TOOL_NOT_AVAILABLE: "هذا النشاط لم يعد يقبل هذا الطلب عبر جاسم.",
};

export async function executeConnectRequestTurn(input: { actorId: string; market: ConnectMarket; message: string }): Promise<Turn | null> {
  const text = foldArabicLetters(input.message).replace(/ة/g, "ه").replace(/[؟?!.،,]/gu, " ").replace(/\s+/g, " ").trim();
  if (TRACK.test(text)) {
    const entries = await connectTracking({ actorId: input.actorId, market: input.market, network: injectedNetwork });
    if (!entries.length) return advice("لا توجد لديك طلبات عبر النشاطات المربوطة بجاسم كونكت.");
    const lines = entries.map((entry, index) =>
      entry.kind === "MANUAL"
        ? `${index + 1}. ${entry.store}: ${entry.statusText}${entry.location ? ` — الموقع الذي شاركه النشاط: ${entry.location.latitude.toFixed(4)}، ${entry.location.longitude.toFixed(4)}` : ""}`
        : `${index + 1}. ${entry.store}: ${entry.state} (حسب نظام النشاط)`,
    );
    return advice(`حالة طلباتك عبر النشاطات المربوطة، كما يقولها كل نشاط الآن:\n${lines.join("\n")}\nلا أحفظ موقعًا؛ أقرأ الحالة من النشاط عند سؤالك.`);
  }
  const parsed = parseRequestFrom(input.message);
  if (!parsed) return null;
  const outcome = await startConnectRequest({ actorId: input.actorId, market: input.market, businessName: parsed.businessName, request: parsed.request, network: injectedNetwork });
  switch (outcome.status) {
    case "NOT_A_REQUEST":
      return advice("لم أفهم الطلب. اكتب مثلًا: «اطلب من <اسم النشاط>: وصلني من … إلى …».");
    case "UNKNOWN_BUSINESS":
      return advice(`لا يوجد نشاط مربوط في سوقك باسم «${outcome.businessName.slice(0, 60)}». لم أرسل شيئًا.`);
    case "NOT_OFFERED":
      return advice(`«${outcome.businessName}» لا يقبل هذا النوع من الطلبات عبر جاسم الآن. لم أرسل شيئًا.`);
    case "MISSING":
      return advice(`لأرسل طلبك إلى «${outcome.businessName}» أحتاج: ${outcome.missing.map((item) => item.label).join("، ")}. أعد كتابة الطلب كاملًا مع هذه المعلومات. لم أرسل شيئًا.`);
    case "REFUSED":
      return advice(`${REFUSALS[outcome.refusal] ?? "رفض النظام هذا الطلب."} (${outcome.businessName})`);
    case "AWAITING_CONFIRMATION": {
      const quote = quoteLine(outcome.quote);
      return {
        tool: "connectIntent",
        version: 1,
        result: {
          kind: "SURFACE",
          surface: "CONNECT_RESULTS",
          resultSetId: randomUUID(),
          query: {},
          listings: [],
          prompt: `جهّزت طلبك إلى «${outcome.businessName}».${quote ? ` عرض النشاط نفسه: ${quote}.` : ""} راجع ما سيُرسل في البطاقة، ولن يُرسل شيء قبل أن تؤكد. السعر والدفع والتنفيذ لدى النشاط.`,
          connectToolResult: { ...outcome.call, connector: outcome.businessName },
        } as ToolResult,
      };
    }
  }
}

// ─── G3b: delivery requests the general router does not read ───────────────────────────────────────

const ROUTE_LABEL = { TOOL: "عبر نظامه", MANUAL_LINK: "برابط الطلب اليدوي", JASSIM_DRIVERS: "سائقو جاسم" } as const;

async function executeDeliveryFallbackTurn(input: { marketId: string; message: string; actorId?: string }): Promise<Turn | null> {
  const plan = await planDelivery({ marketId: input.marketId, message: input.message, home: (await savedPlace(input.actorId))?.label.replace("، ", " ") });
  if (!plan) return null;
  const said = saidLine(plan.request);
  if (plan.status === "ASK")
    return advice(`فهمت أنك تريد توصيلًا${said ? ` (${said})` : ""}. ${plan.ask}\nاكتب الطلب كاملًا، مثلًا: «${plan.example}». لم أرسل شيئًا.`);
  if (plan.status === "NO_ROUTE")
    return advice(`فهمت طلب التوصيل (${said}). لا يوجد في سوقك الآن نشاط مربوط أو سائق متاح يقدّمه. لم أرسل طلبك لأي جهة.`);
  const lines = plan.routes.map((route, index) => `${index + 1}. ${route.businessName} (${ROUTE_LABEL[route.via]})${route.missing.length ? ` — ينقص: ${route.missing.map((item) => item.label).join("، ")}` : ""}`);
  const options = plan.routes
    .filter((route) => route.via !== "JASSIM_DRIVERS")
    .slice(0, 4)
    .map((route) => ({ label: `اطلب من ${route.businessName.slice(0, 24)}`, message: `اطلب من ${route.businessName}: ${plan.text}` }));
  const drivers = plan.routes.find((route) => route.via === "JASSIM_DRIVERS");
  if (drivers) options.push({ label: "اطلب سائق جاسم", message: `اطلب سائق جاسم: ${plan.text}` });
  return advice(`فهمت طلب التوصيل: ${said}.\nمن يقدر ينفّذه في سوقك:\n${lines.join("\n")}\nالسعر والتنفيذ لدى المنفّذ نفسه، ولن أرسل شيئًا قبل تأكيدك.`, options);
}

// ─── G5: Jassim's own orders use connected businesses ──────────────────────────────────────────────

async function executeOrderServiceTurn(input: { actorId: string; marketId: string; message: string }): Promise<Turn | null> {
  const plan = await planOrderService(input);
  if (!plan) return null;
  const service = SERVICE_LABEL[plan.service];
  if (plan.status === "NO_ORDER") return advice(`لا يوجد لديك طلب مفتوح في هذا السوق أطلب له ${service}. لم أرسل شيئًا.`);
  if (plan.status === "NO_MATCH") return advice(`لا يوجد في سوقك الآن نشاط مربوط بجاسم كونكت يقدّم ${service} لـ«${plan.title}». لم أرسل طلبك لأي جهة.`);
  const lines = plan.matches.map((match, index) => `${index + 1}. ${match.businessName} (${match.kindLabel}، ${VIA[match.via] ?? ""})${match.missing.length ? ` — ينقص: ${match.missing.map((item) => item.label).join("، ")}` : ""}`);
  const options = plan.matches.slice(0, 4).map((match) => ({ label: `اطلب من ${match.businessName.slice(0, 24)}`, message: `اطلب من ${match.businessName}: ${plan.text}` }));
  return advice(
    `طلبك «${plan.title}» يحتاج ${service}. هذه نشاطات مربوطة في سوقك تقدّمه:\n${lines.join("\n")}\nلا أشارك شيئًا من بيانات طلبك (السعر أو العنوان أو البائع)؛ يصل النشاط اسم المنتج وما تكتبه أنت فقط، ولن أرسل شيئًا قبل تأكيدك.`,
    options,
  );
}

// ─── G6: hidden contact ─────────────────────────────────────────────────────────────────────────────

const GENERIC_PARTY = /^(?:ال)?(?:نشاط|محل|سائق|سايق|مندوب|كابتن|مطعم|فني)$/u;
const RELAY = /^\s*(?:جاسم\s+)?(?:رسال[ةه]|ارسل|أرسل|قل|بلغ|بلّغ)\s+(?:إلى\s+|الى\s+|ل)(.{1,60}?)\s*[:：]\s*([\s\S]{1,600})$/u;
const CALL = /^\s*(?:جاسم\s+)?(?:اتصل|كلم|كلّم|اتصال|ابي\s+اتصل|ابغى\s+اتصل)\s+(?:ب|مع\s+)?(?:ال)?(?:نشاط|محل|سائق|سايق|مندوب|كابتن|مطعم|فني)\s*[؟?.!]*$/u;

export async function executeHiddenContactTurn(input: { actorId: string; market: ConnectMarket; message: string }): Promise<Turn | null> {
  if (CALL.test(input.message))
    return advice("الاتصال الصوتي داخل التطبيق غير مفعّل بعد. راسل النشاط من هنا دون أن يرى أحدكما رقم الآخر: اكتب «رسالة للنشاط: نصّ رسالتك».");
  const match = RELAY.exec(input.message);
  if (!match) return null;
  // «ارسل لي …» / «أرسل له: …» (a deal's other party) are not a message to a connected business.
  if (/^(?:ي|نا|ك|كم|ه|ها|هم|هن)(?:\s|$)/u.test(match[1]!.trim())) return null;
  const target = match[1]!.trim().replace(/^ل/u, "");
  const text = match[2]!.trim();
  const businessName = GENERIC_PARTY.test(target) ? undefined : target;
  // The business's own channel first, when it opened one to customers.
  const partnerId = businessName
    ? (await marketCapabilityProfiles(input.market.id, 200, "CUSTOMER")).find((profile) => profile.businessName === businessName)?.partnerId
    : (await openRelayRequest(input.actorId))?.row.partnerId;
  if (partnerId) {
    const channel = (await customerToolsOf(partnerId)).find((tool) => tool.capability === "MESSAGE");
    if (channel) {
      const filled = argumentsFor(channel.schema, {}, text);
      if (!filled.missing.length) {
        const call = await callConnectTool({ actorId: input.actorId, market: input.market, integrationId: channel.integrationId, toolName: channel.name, arguments: filled.args });
        if (call.status === "CONFIRMATION_REQUIRED")
          return {
            tool: "connectIntent",
            version: 1,
            result: { kind: "SURFACE", surface: "CONNECT_RESULTS", resultSetId: randomUUID(), query: {}, listings: [], prompt: "جهّزت رسالتك عبر قناة النشاط نفسه. راجعها في البطاقة؛ لن تُرسل قبل أن تؤكد، ولن يُرسل رقمك.", connectToolResult: { ...call, connector: businessName ?? "النشاط" } } as ToolResult,
          };
      }
    }
  }
  const sent = await sendToBusiness({ actorId: input.actorId, text, businessName });
  if (sent.status === "NO_OPEN_REQUEST") return advice(businessName ? `لا يوجد لديك طلب مفتوح لدى «${businessName.slice(0, 60)}» أراسله عنه. لم أرسل شيئًا.` : "لا يوجد لديك طلب مفتوح لدى نشاط مربوط أراسله عنه. لم أرسل شيئًا.");
  if (sent.status === "RATE_LIMITED") return advice(`أرسلت رسائل كثيرة إلى «${sent.store}» خلال الساعة الأخيرة. انتظر ردّه أو حاول لاحقًا.`);
  return advice(`أرسلت رسالتك إلى «${sent.store}» دون رقمك${sent.masked ? "، وأخفيت ما يشبه رقمًا أو بريدًا فيها" : ""}. سيصلك ردّه في هذه المحادثة.`);
}

// ─── G7: Jassim's own drivers, and Bird prizes on the same path ─────────────────────────────────────

const JASSIM_DRIVER_REQUEST = /^\s*(?:جاسم\s+)?اطلب\s+(?:سائق|سايق)\s+جاسم\s*[:：]\s*([\s\S]{3,600})$/u;
const PRIZE_DELIVERY = /(?:وصل|وصّل|توصيل|يوصل|يجيب|جيب|جيبو|اجيب)\S*\s+(?:لي\s+)?(?:ال)?جائز(?:ت|ه|ة)(?:ي|ي)?/u;
const PRIZE_DESTINATION = /\s(?:الى|إلى|لـ?)\s*([^\s،,.!؟?][^،,.!؟?]{1,60})$/u;

async function executePrizeDeliveryTurn(input: { actorId: string; marketId: string; message: string }): Promise<Turn | null> {
  const text = input.message.replace(/[أإآ]/gu, "ا").trim();
  if (!PRIZE_DELIVERY.test(text)) return null;
  const prize = await prizeToDeliver(input.actorId, input.marketId);
  if (!prize) return advice("لا توجد لديك جائزة مادية صالحة للاستلام في هذا السوق. لم أرسل شيئًا.");
  const origin = prize.store;
  const destination = PRIZE_DESTINATION.exec(text)?.[1]?.trim();
  const label = prize.label;
  if (!destination) return advice(`جائزتك «${label}» لدى «${origin}». إلى أين أوصلها؟ اكتب مثلًا: «وصّل جائزتي الى البيت». لم أرسل شيئًا.`);
  const request = `ابي توصيل جائزة ${label} من ${origin} الى ${destination}`;
  const name = await jassimDriversBusinessName(input.marketId);
  if (!name) return advice(`فهمت: توصيل جائزتك «${label}» من «${origin}» إلى ${destination}. لا يوجد سائق من سائقي جاسم متاح في سوقك الآن. لم أرسل شيئًا.`);
  return advice(
    `فهمت: توصيل جائزتك «${label}» من «${origin}» إلى ${destination}. يستلمها السائق بعد أن يتحقق المعلن من رمز جائزتك كالمعتاد، ويغلق التوصيل برمز التسليم الذي يصلك. لن أرسل شيئًا قبل تأكيدك.`,
    [{ label: "اطلب سائق جاسم", message: `اطلب سائق جاسم: ${request}` }],
  );
}
