/**
 * Jassim Connect G3b (2026-12-22): a dedicated route for delivery requests the general router (G2)
 * does not read, e.g. «ودّي هالكيس لأمي في الزرقاء» or «ابي احد يجيب لي غرض من البقالة للبيت».
 *
 *   - Fixed code reads where from, where to, what and when; whatever is missing is asked for.
 *   - The request is rewritten into one plain delivery sentence that the general path (G2/G3) reads,
 *     so the quote → confirmation → receipt → tracking card are the same for every business.
 *   - Order of routes: a business with its own system (TOOL), then a business without one through the
 *     manual link (G4), then Jassim's own drivers (G7) when that route is on. Nothing is sent here.
 */
import { foldArabicLetters, normalizeDigits } from "../ai/arabic-normalization";
import { SLOT_LABELS, type ConnectSlot } from "./capability-profile";
import { connectIntentOf, OWN_ORDER_DELIVERY, routeConnectIntent, type ConnectMatch } from "./intent-router";

export type DeliveryRequest = {
  slots: Partial<Record<"ORIGIN" | "DESTINATION" | "ITEM" | "TIME", string>>;
  missing: ("ORIGIN" | "DESTINATION" | "ITEM")[];
};

const fold = (message: string) =>
  foldArabicLetters(normalizeDigits(message))
    .replace(/ة/g, "ه")
    .replace(/[؟?!.،,]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

// A delivery verb said as a request, or a courier noun with a request verb. A question about a listing
// («هل فيه توصيل؟») or a report that something arrived («وصلني الطلب») is not one.
const VERB = String.raw`(?:ودي|وديلي|وصل|وصلي|وصللي|ارسل|ارسلي|اشحن|جيب|جيبلي|يجيب|يجيبلي|يوصل|يوصللي|يودي|يستلم|استلم|يسلم|سلم|ينقل|انقل)`;
const COURIER = /(?:^|\s)(?:ابي|ابغي|اريد|بدي|احتاج|محتاج|اطلب|اطلبلي)\s+(?:لي\s+)?(?:مندوب|دليفري|ديليفري|سايق|سواق)(?:\s|$)|^(?:دليفري|ديليفري|مندوب|توصيل)\s+(?:من|الى|لعند)\s/u;
// «أريد أحد …» names no courier: it is a delivery request only when what they do is a delivery verb
// («أريد أحد ينظف بيتي» asks for a cleaner).
const SOMEONE_TO_DELIVER = new RegExp(String.raw`(?:^|\s)(?:ابي|ابغي|اريد|بدي|احتاج|محتاج|اطلب|اطلبلي)\s+(?:لي\s+)?(?:احد|حدا|شخص)\s+(?:.{0,40}\s)?${VERB}(?:\s|$)`, "u");
const ACTION = new RegExp(String.raw`(?:^|\s)${VERB}(?:\s+لي)?\s`, "u");
const NOT_REQUEST = /(?:^|\s)(?:هل|فيه|في\s+عندكم|عندكم)\s+(?:توصيل|دليفري|شحن)(?:\s|$)|(?:^|\s)(?:وصلني|وصلتني|وصلك|وصل)\s+(?:لي\s+)?(?:الطلب|الغرض|الطرد|الشحنه)(?:\s|$)|^(?:هل|متى|ليش|كيف)\s|(?:^|\s)(?:يوصل|يوصللي|توصيل|توصل|وصل|ودي|يودي)\s+(?:لي\s+)?(?:طلبي|طلباتي|طلبيتي|الطلب|طلبيه|الطلبيه)(?:\s|$)|(?:^|\s)(?:لا|ما)\s+(?:استطيع|اقدر|بقدر)(?:\s|$)/u;
const STOP = String.raw`(?=\s+(?:الساعه|بكره|بكرا|اليوم|الحين|الان|الليله|بعد\s+\d|من\s|الى\s|الي\s|لعند\s|لحد\s|ل\S)|\s*$)`;
const TIME = /(?:^|\s)(الحين|الان|اليوم|بكره|بكرا|الليله|بعد\s+\d+\s*(?:دقيقه|دقائق|ساعه|ساعات)|الساعه\s+\d{1,2}(?::\d{2})?(?:\s*(?:الصبح|العصر|المغرب|بالليل|مساء|صباحا))?)(?=\s|$)/u;
const ITEM_STOP = new Set(["من", "الى", "الي", "لي", "احد", "حدا", "لعند", "لحد", "هذا", "هذي", "هاذا"]);

/** Pure: undefined when the message is not a delivery request (the marketplace or G2 answers it). */
export function deliveryRequestOf(message: string): DeliveryRequest | undefined {
  const text = fold(message);
  if (NOT_REQUEST.test(text) || OWN_ORDER_DELIVERY.test(text)) return undefined;
  const courier = COURIER.test(text) || SOMEONE_TO_DELIVER.test(text);
  const action = ACTION.test(text);
  if (!courier && !action) return undefined;
  const slots: DeliveryRequest["slots"] = {};
  const origin = new RegExp(String.raw`(?:^|\s)من\s+(?:عند\s+)?(.{2,60}?)${STOP}`, "u").exec(text)?.[1];
  // «إلى البيت», «لعند أمي», or the attached «للبيت» / «لأمي».
  const destination =
    new RegExp(String.raw`(?:^|\s)(?:الى|الي|لعند|لحد)\s+(.{2,60}?)(?=\s+(?:الساعه|بكره|بكرا|اليوم|الحين|الان|الليله|بعد\s+\d)|\s*$)`, "u").exec(text)?.[1] ??
    new RegExp(String.raw`(?:^|\s)ل(?:ل)?(?!ي\s|ي$)(\S{2,}(?:\s+(?:في|ب)\s+\S+)?)(?=\s+(?:الساعه|بكره|بكرا|اليوم|الحين|الان|الليله|بعد\s+\d)|\s*$)`, "u").exec(text)?.[1];
  // A destination needs a place; «من …» alone with a delivery verb is still a request.
  if (!origin && !destination && !courier) return undefined;
  if (origin) slots.ORIGIN = origin.trim();
  // «للبيت» is «ل» + «البيت».
  if (destination) slots.DESTINATION = (/(?:^|\s)لل\S/u.test(text) && !/^ال/u.test(destination) && text.includes(`لل${destination}`) ? `ال${destination}` : destination).trim();
  const time = TIME.exec(text)?.[1];
  if (time) slots.TIME = time.trim();
  const after = new RegExp(String.raw`(?:^|\s)${VERB}(?:\s+لي)?\s+(?:(?:هذا|هذي|هاذا|هاي)\s+)?(\S+)`, "u").exec(text)?.[1]?.replace(/^(?:هال|ها(?=ل))/u, "ال").replace(/^ها(?!ل)/u, "ال");
  if (after && !ITEM_STOP.has(after) && !/^(?:ل|من)/u.test(after)) slots.ITEM = after;
  const missing = (["ORIGIN", "DESTINATION", "ITEM"] as const).filter((slot) => !slots[slot]);
  return { slots, missing };
}

/** Pure: the one plain sentence the general router reads (G2 DELIVERY), with every slot in place. */
export function canonicalDelivery(request: DeliveryRequest) {
  const { ORIGIN, DESTINATION, ITEM, TIME: when } = request.slots;
  return `ابي توصيل ${ITEM ?? "غرض"} من ${ORIGIN} الى ${DESTINATION}${when ? ` ${when}` : ""}`.replace(/\s+/g, " ").trim();
}

export type DeliveryRoute = { via: "TOOL" | "MANUAL_LINK" | "JASSIM_DRIVERS"; businessName: string; missing: ConnectMatch["missing"] };

/** Optional third route (G7). Registered by Jassim's own drivers when that route is on. */
type DriverRoute = (marketId: string) => Promise<DeliveryRoute | null>;
let jassimDrivers: DriverRoute | null = null;
export function registerJassimDriverRoute(route: DriverRoute | null) {
  jassimDrivers = route;
}

export type DeliveryPlan =
  | { status: "ASK"; request: DeliveryRequest; ask: string; example: string }
  | { status: "ROUTED"; request: DeliveryRequest; text: string; routes: DeliveryRoute[] }
  | { status: "NO_ROUTE"; request: DeliveryRequest };

const ASK: Record<DeliveryRequest["missing"][number], string> = { ORIGIN: "من أين أستلمه؟", DESTINATION: "إلى أين أوصله؟", ITEM: "ما الذي سيُوصَّل؟" };

export async function planDelivery(input: { marketId: string; message: string; home?: string }): Promise<DeliveryPlan | undefined> {
  // The general router reads it already: it answers (G2), not this route.
  if (connectIntentOf(input.message)) return undefined;
  const request = deliveryRequestOf(input.message);
  if (!request) return undefined;
  // «وصل لي …» without a destination goes to the area the user saved; they see it before anything is sent.
  if (input.home && !request.slots.DESTINATION && /(?:^|\s)(?:لي|لعندي)(?:\s|$)|(?:لي|لنا)(?=\s)/u.test(fold(input.message))) {
    request.slots.DESTINATION = input.home;
    request.missing = request.missing.filter((slot) => slot !== "DESTINATION");
  }
  if (request.missing.length) {
    const { ORIGIN, DESTINATION, ITEM } = request.slots;
    const example = `وصّل ${ITEM ?? "<الغرض>"} من ${ORIGIN ?? "<مكان الاستلام>"} الى ${DESTINATION ?? "<مكان التسليم>"}`;
    return { status: "ASK", request, ask: request.missing.map((slot) => ASK[slot]).join(" "), example };
  }
  const text = canonicalDelivery(request);
  const routing = await routeConnectIntent({ marketId: input.marketId, message: text });
  const matches = routing?.status === "MATCHED" ? routing.matches : [];
  const routes: DeliveryRoute[] = [
    ...matches.filter((match) => match.via === "TOOL"),
    ...matches.filter((match) => match.via === "MANUAL_LINK"),
  ].map((match) => ({ via: match.via as "TOOL" | "MANUAL_LINK", businessName: match.businessName, missing: match.missing }));
  const drivers = jassimDrivers ? await jassimDrivers(input.marketId).catch(() => null) : null;
  if (drivers) routes.push(drivers);
  return routes.length ? { status: "ROUTED", request, text, routes } : { status: "NO_ROUTE", request };
}

export function saidLine(request: DeliveryRequest) {
  return (Object.entries(request.slots) as [ConnectSlot, string][]).map(([slot, value]) => `${slot === "ITEM" ? "الغرض" : SLOT_LABELS[slot]}: ${value}`).join("، ");
}
