/**
 * How a shop owner talks about the order being prepared (DINAR_SHOP_WORDS, off by default; needs
 * DINAR_COMBINED_ORDER): «بدي 10 كراتين مونتك», «الأول، ضيفلي 10 كراتين», «زيدلي كمان 5», «لا، رجّعهم 10»,
 * «ورجيني طلبيتي», «اختار الأرخص», «جهزلي طلبي المعتاد». Read by code, answered with the supply-order card:
 * nothing is ordered by words. A sentence with one word it does not know is left to the rest of Jassim.
 */
import { eq } from "drizzle-orm";
import { db, offers } from "@workspace/db";
import { MAX_SUPPLY_ITEMS, combinedOrderOn, openSupplyPlan, pastSupply, planSupply, type PlannedItem, type SupplyItem } from "../lib/supply-order";
import type { marketFor } from "../lib/markets";
import { resolveReference } from "./action-foundation";
import { findOrdinalMention } from "./arabic-normalization";
import { UNIT_WORDS, fold } from "./bulk-compare-turn";
import { wordNumber } from "./canonical-offer";
import { itemOf, plannedReply, supplyReply } from "./supply-order-turn";

export const shopWordsOn = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_SHOP_WORDS?.trim().toLowerCase() === "true" && combinedOrderOn(env);

const ADD = /^(?:ضيف|اضف|ضف|حط|زيد|زود)(?:لي|لنا)?$/u;
const SET = /^(?:رجع|خلي|خل|اجعل)(?:هم|ها|ه|هن)?$/u;
const FILLER = /^(?:لي|لنا|كمان|ايضا|من|الي|على|علي|في|بس|العرض|المنتج|(?:لل|لـ|ل|ال|بال)?(?:سله|طلبيه|طلب)|(?:ل)?(?:سلتي|طلبيتي))$/u;
const UNIT = new RegExp(`^${UNIT_WORDS}$`, "u");
const PAIRS = new Set(["كرتونتين", "صندوقين", "كيسين", "شوالين", "ربطتين", "علبتين", "حبتين", "قطعتين"]);
const SHOP = "(?:محل|متجر|سوبر\\s?ماركت|ميني\\s?ماركت|ماركت|بقاله|دكان|مطعم|مقهي)(?:ي|نا)?";
const WANT = "(?:بدي|ابي|اريد|ابغي|احتاج|لازمني|محتاج)";
const GET = "(?:جهز|حضر|رتب|اعمل|كرر|عيد|اعد|اطلب|هات|جيب)";

export type ShopWords =
  | { kind: "ADD" | "SET"; quantity?: number; ordinal?: number; name?: string; /** Counted in cartons, boxes…: a shop's order even with none open. */ pack?: true }
  | { kind: "ONE"; item: SupplyItem }
  | { kind: "LIST_WITHOUT_COUNTS"; names: string[] }
  | { kind: "SHOW" }
  | { kind: "PREPARE" }
  | { kind: "CHEAPEST" }
  | { kind: "USUAL" }
  | { kind: "LAST_WEEK"; cheaper: boolean };

const clean = (message: string) => fold(message).replace(/[،,:؛;.!؟?"«»]+/gu, " ").replace(/\s+/gu, " ").trim()
  .replace(/^(?:(?:يا\s+)?جاسم|طيب|لا|اه|اي|ايوه|نعم|تمام|اوكي|يلا|ماشي|خلص|لو سمحت|بس)\s+/u, "").replace(/^(?:بس|يلا|خلص)\s+/u, "").replace(/\s+(?:لو سمحت|من فضلك)$/u, "");

/** Pure: what the sentence does to the order being prepared, or null when any word is not understood. */
export function shopWordsOf(message: string): ShopWords | null {
  const text = clean(message);
  if (!text || text.length > 160) return null;
  if (/^(?:(?:و?رج|فرج)يني|ورني|وريني|اعرض(?:\s*لي)?|هات)\s+(?:طلبيتي|الطلبيه|سلتي)(?:\s+(?:الان|الحين|هلا))?$/u.test(text)) return { kind: "SHOW" };
  // The card shows each supplier's total.
  if (/^(?:كم|شو|قديش|وش|ايش|ما)\s+(?:هو\s+)?(?:مجموع|اجمالي|حساب|صار\s+(?:مجموع|حساب))\s+(?:طلبيتي|الطلبيه|سلتي|السله)$/u.test(text)) return { kind: "SHOW" };
  if (new RegExp(`^${GET}(?:\\s*لي)?\\s+(?:كل\\s+)?(?:ال)?(?:طلبيات|طلبيه|طلبات)$`, "u").test(text)) return { kind: "PREPARE" };
  if (/^(?:اختار|اختر|خذ|خد|نقي)(?:\s*لي)?\s+(?:ال)?ارخص(?:\s+(?:واحد|شي|فيهم|منهم))?$/u.test(text)) return { kind: "CHEAPEST" };
  if (new RegExp(`^(?:(?:${GET}|${WANT})(?:\\s*لي)?\\s+){0,2}(?:طلبي|طلبيتي|الطلبيه|الطلب|طلبيه|طلب)\\s+(?:ال)?(?:معتاد|معتاده|عادي|عاديه|كل\\s+مره|كل\\s+اسبوع)$`, "u").test(text)) return { kind: "USUAL" };
  const again = new RegExp(`^(?:(?:${GET}|${WANT})(?:\\s*لي)?\\s+){0,2}(?:نفس|مثل|زي)?\\s*(?:طلبيه|الطلبيه|طلبيتي|طلبيات|طلب|الطلب|طلبي)\\s+(?:تبع\\s+|تاع\\s+)?(?:الاسبوع\\s+(?:الماضي|اللي\\s+فات|السابق)|المره\\s+(?:الماضيه|اللي\\s+فاتت|السابقه))(.*)$`, "u").exec(text);
  if (again) {
    const rest = again[1]!.trim();
    if (!rest) return { kind: "LAST_WEEK", cheaper: false };
    return /^(?:(?:بس|لكن|و|هالمره|هاي|المره|هذه|بدي|ابي|اريد|اوفر|وفر|وفرلي|ارخص|باقل|سعر|شوي|اكثر|يكون|تكون)(?:\s+|$))+$/u.test(rest) && /وفر|ارخص|اقل/u.test(rest) ? { kind: "LAST_WEEK", cheaper: true } : null;
  }
  const words = text.split(" ");
  const verb = words.findIndex((word) => ADD.test(word) || SET.test(word));
  if (verb >= 0 && verb <= 3) {
    const kind = ADD.test(words[verb]!) ? "ADD" : "SET";
    let ordinal: number | undefined;
    let quantity: number | undefined;
    const unknown: string[] = [];
    words.forEach((word, index) => {
      if (index === verb) return;
      const mention = findOrdinalMention(word);
      const count = PAIRS.has(word) ? 2 : wordNumber(word);
      if (mention?.kind === "INDEX" && ordinal === undefined) ordinal = mention.index + 1;
      else if (count !== undefined && quantity === undefined && Number.isInteger(count) && count >= 1 && count <= 100_000) quantity = count;
      else if (!UNIT.test(word) && !FILLER.test(word)) unknown.push(word);
    });
    if (!unknown.length) return ordinal === undefined && quantity === undefined ? null : { kind, ...(quantity ? { quantity } : {}), ...(ordinal ? { ordinal } : {}) };
    // «ضيف 5 كراتين شاي», and «زيد المشروبات» whose count is asked for.
    const rest = words.slice(verb + 1).filter((word) => !/^(?:لي|لنا|كمان|ايضا)$/u.test(word)).join(" ").replace(/\s+(?:ل|لل|على|علي)\s*(?:ال)?(?:سله|طلبيه|طلبيتي)$/u, "");
    if (kind !== "ADD" || verb !== 0 || ordinal !== undefined || unknown.length > 5) return null;
    const item = itemOf(rest);
    return item ? { kind, quantity: item.quantity, name: item.name, ...(item.unit ? { pack: true } : {}) } : quantity === undefined && unknown.length <= 3 ? { kind, name: rest.replace(/^ال/u, "") } : null;
  }
  const shop = new RegExp(`^(?:${WANT}|اطلب|اشتري)(?:\\s+(?:اطلب|اشتري|طلبيه|اغراض))?\\s+(?:لل|ل)\\s?${SHOP}\\s+(.+)$`, "u").exec(text);
  if (shop && !/\d/u.test(shop[1]!)) {
    const names = shop[1]!.split(/\s+و\s*(?=\S{3})/u).map((name) => name.trim()).filter(Boolean);
    return names.length >= 2 && names.length <= MAX_SUPPLY_ITEMS && names.every((name) => name.split(" ").length <= 3) ? { kind: "LIST_WITHOUT_COUNTS", names } : null;
  }
  const wanted = new RegExp(`^${WANT}\\s+(.+)$`, "u").exec(text);
  const item = wanted && itemOf(wanted[1]!);
  // «بدي 2 كرسي» is an ordinary search; a counted pack of a product is a shop's order.
  return item?.unit && item.quantity >= 2 && item.name.split(" ").length <= 5 ? { kind: "ONE", item: { quantity: item.quantity, name: item.name } } : null;
}

/** «شوفلي مين أرخص واحد ببيع مونتك» and «بدي أبعت طرد من عمّان للزرقاء» in the words Jassim already answers by code. */
export function shopCommand(message: string): string {
  if (!shopWordsOn()) return message;
  const text = clean(message);
  // «عندي بقالة وبدي أشتري بضاعة جملة»: what the shop needs is asked for; it is no registration.
  if (new RegExp(`^(?:(?:انا\\s+)?(?:عندي|صاحب|لدي)\\s+${SHOP}\\s+و?\\s*)?(?:${WANT}|كيف)\\s+(?:اشتري|اطلب|اجيب)\\s+(?:(?:بضاعه|اغراض|منتجات)(?:\\s+(?:ب|بال)?جمله)?(?:\\s+ل\\s*${SHOP})?|(?:ب|بال)جمله)$`, "u").test(text)) return "طلبية:";
  const cheapest = /^(?:(?:شوف|دور|قول|احكي|جيب)(?:\s*لي)?\s+)?(?:مين|منو|من)\s+(?:هو\s+)?(?:ارخص\s+(?:واحد|حدا|تاجر|بائع|محل|مورد)\s+)?(?:ب|ي|بي)بيع\s+(?:ارخص\s+)?(.{2,60})$/u.exec(text);
  if (cheapest && /ارخص/u.test(text)) return `أرخص ${cheapest[1]}`;
  const parcel = new RegExp(`^(?:${WANT}\\s+)?(?:ابعت|ابعث|ارسل|اشحن|اودي)\\s+(طرد|كرتونه|غرض|شنطه|ظرف)\\s+من\\s+(.{2,40}?)\\s+(?:(?:الي|على|علي|لعند)\\s+|ل(ل?))(.{2,40})$`, "u").exec(text);
  return parcel ? `ابي توصيل ${parcel[1]} من ${parcel[2]} الى ${parcel[3] ? "ال" : ""}${parcel[4]}` : message;
}

type Input = { conversationId: string; message: string; market: Awaited<ReturnType<typeof marketFor>>; actorId: string };
const HOW = "اكتب المنتجات بكمياتها في رسالة واحدة، مثل: طلبية: 20 كرتونة ماء، 10 كراتين عصير، 5 شاي.";
const kept = ({ quantity, name, first, ref, listingIds }: PlannedItem): SupplyItem => ({ quantity, name, ref, listingIds, ...(first ? { first } : {}) });

export async function executeShopWordsTurn(input: Input) {
  if (!shopWordsOn()) return null;
  const said = shopWordsOf(input.message);
  if (!said) return null;
  const plan = (items: SupplyItem[]) => planSupply({ actorId: input.actorId, market: input.market, conversationId: input.conversationId, items });
  if (said.kind === "ONE") return plannedReply(await plan([said.item]));
  if (said.kind === "LIST_WITHOUT_COUNTS")
    return supplyReply("كم تحتاج من كل صنف؟", [`اكتب الكميات فأجد الموردين: طلبية: ${said.names.map((name) => `10 كراتين ${name}`).join("، ")}.`, "غيّر الأرقام كما تريد، أو اكتب اسم منتج محدد بدل الصنف."]);
  if (said.kind === "USUAL" || said.kind === "LAST_WEEK") {
    const past = await pastSupply({ actorId: input.actorId, market: input.market, lastWeek: said.kind === "LAST_WEEK" });
    if (!past.items.length) return supplyReply("لا أجد طلبات سابقة لك", [HOW]);
    const cheaper = said.kind === "LAST_WEEK" && said.cheaper;
    const ready = await plan(past.items.slice(0, MAX_SUPPLY_ITEMS).map(({ first, ...item }) => ({ ...item, ...(first ? (cheaper ? { known: first } : { first }) : {}) })));
    return plannedReply(ready, past.day ? ["لا طلبات لك في الأسبوع الماضي، فأخذت آخر ما طلبته."] : [], cheaper ? "الأصناف والكميات نفسها، والمورد الأرخص أولًا." : "من طلباتك السابقة، بأسعار اليوم.");
  }
  const open = await openSupplyPlan(input);
  if (said.kind === "SHOW") return open ? supplyReply("هذه طلبيتك", ["غيّر الكمية أو المورد من البطاقة، ثم أرسل."], open.id) : supplyReply("لا توجد طلبية مفتوحة هنا", ["لرؤية ما أرسلته قل «طلباتي».", HOW]);
  if (said.kind === "PREPARE") return open ? supplyReply("هذه طلبيتك", ["راجعها ثم أرسل."], open.id) : supplyReply("لا توجد طلبية مفتوحة هنا", [HOW]);
  const items = open?.items.map(kept) ?? [];
  if (said.kind === "CHEAPEST") {
    // Over search results the buyer's own «اختار الأرخص» answers; here it is about the list's suppliers.
    if (!open?.latest) return null;
    const fresh = open.items.map((item) => (item.sent ? kept(item) : { quantity: item.quantity, name: item.name, ref: item.ref, ...(item.first ? { known: item.first } : {}) }));
    return plannedReply(await plan(fresh), [], "المورد الأرخص أولًا لكل منتج.");
  }
  // «الأول» in a one-product list is its first supplier; in a longer one, its first line.
  const oneLine = open?.latest && open.items.length === 1 && said.ordinal !== undefined;
  let at = open?.latest ? (oneLine ? 0 : said.ordinal !== undefined ? said.ordinal - 1 : open.items.length - 1) : -1;
  if (open?.latest && said.name) at = open.items.findIndex((item) => fold(item.name).includes(said.name!.replace(/^ال/u, "")));
  const line = open?.items[at];
  if (said.name && said.quantity === undefined) return open ? supplyReply(`كم أزيد من «${said.name}»؟`, [`اكتب مثلًا: زيد 5 كراتين ${said.name}.`], open.id) : null;
  if (line) {
    const supplier = oneLine ? line.listingIds[said.ordinal! - 1] : line.first;
    if (oneLine && !supplier) return supplyReply("لا يوجد مورد بهذا الرقم في البطاقة", ["اختر المورد من البطاقة."], open!.id);
    const quantity = said.quantity === undefined ? line.quantity : said.kind === "ADD" && !oneLine ? line.quantity + said.quantity : said.quantity;
    if (line.sent && said.kind === "SET") return supplyReply("هذا الطلب أُرسل إلى المورد", ["لا أغيّر كمية طلب مرسل. عدّله مع المورد من «طلباتي»."], open!.id);
    if (quantity > 100_000) return null;
    const next: SupplyItem = { quantity: line.sent ? said.quantity ?? line.quantity : quantity, name: line.name, ...(supplier ? { first: supplier } : {}), ...(line.sent ? {} : { ref: line.ref }) };
    const list = line.sent ? [...items, next] : items.map((item, index) => (index === at ? next : item));
    return plannedReply(await plan(list), [], `«${line.name}»: الكمية الآن ${next.quantity}.`);
  }
  if (said.kind !== "ADD" || (open && items.length >= MAX_SUPPLY_ITEMS)) return null;
  if (said.name) return open ? plannedReply(await plan([...items, { quantity: said.quantity!, name: said.name }])) : said.pack && said.quantity! >= 2 ? plannedReply(await plan([{ quantity: said.quantity!, name: said.name }])) : null;
  if (said.ordinal === undefined || open?.latest) return null;
  const shown = await resolveReference({ conversationId: input.conversationId, marketId: input.market.id, actorId: input.actorId, message: `العرض ${said.ordinal}` });
  const chosen = shown && (await listed(shown.resourceId));
  return chosen ? plannedReply(await plan([...items, { ...chosen, quantity: said.quantity ?? chosen.quantity }])) : null;
}

/** A shown listing as a line of the list: its own title and the smallest count its seller sells. */
async function listed(listingId: string): Promise<SupplyItem | null> {
  const [row] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, listingId));
  const data = row?.data as { title?: unknown; minOrderQuantity?: unknown } | undefined;
  return data?.title ? { name: String(data.title).slice(0, 80), quantity: Math.max(1, Number(data.minOrderQuantity) || 1), first: listingId } : null;
}
