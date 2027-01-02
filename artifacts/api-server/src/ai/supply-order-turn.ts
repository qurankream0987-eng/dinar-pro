/**
 * «طلبية للمحل: 20 كرتونة ماء، 10 كراتين عصير و5 شاي» typed or spoken (DINAR_COMBINED_ORDER): the list is
 * read and the suppliers are found by code. The words send nothing; the card's own button does.
 */
import { randomUUID } from "node:crypto";
import { ProductControlPayload } from "@workspace/api-zod/conversation-runtime";
import { MAX_SUPPLY_ITEMS, combinedOrderOn, planSupply, type SupplyItem } from "../lib/supply-order";
import type { marketFor } from "../lib/markets";
import { TRADERS_ONLY_LINE, UNIT_WORDS, fold } from "./bulk-compare-turn";
import { wordNumber } from "./canonical-offer";
import type { ToolResult } from "./tool-registry";

const SHOP = "(?:ال|لل|ل|لـ)?(?:محل|متجر|سوبر\\s?ماركت|ميني\\s?ماركت|ماركت|بقاله|دكان|مطعم|مقهي)(?:ي|نا)?";
const ASKED = new RegExp(`^(?:(?:جهز|حضر|رتب|اعمل|سوي|بدي|ابي|اريد|ابغي|احتاج)(?:\\s*لي)?\\s+)?(?:ال)?طلبيه(?:\\s+${SHOP})?(?:\\s+(?:من|فيها))?\\s*[:،,\\-\\n]?\\s*`, "u");
const FOR_SHOP = new RegExp(`^(?:احتاج|بدي|ابي|اريد|ابغي|لازمني|اطلب|اشتري)\\s+(?:لل|ل)\\s?${SHOP}\\s*[:،,\\-\\n]?\\s*`, "u");
const WANT = /^(?:احتاج|بدي|ابي|اريد|ابغي|لازمني|اطلب|اشتري)\s+/u;
const PAIR: Record<string, string> = { كرتونتين: "كرتونه", صندوقين: "صندوق", كيسين: "كيس", شوالين: "شوال", ربطتين: "ربطه", علبتين: "علبه", حبتين: "حبه", قطعتين: "قطعه" };
const UNIT_FIRST = new RegExp(`^${UNIT_WORDS}(?:\\s+(?:من\\s+)?|$)`, "u");

export function itemOf(segment: string): (SupplyItem & { unit: boolean }) | null {
  const text = segment.replace(/^و\s*(?=\d)/u, "").trim();
  const [head = "", ...rest] = text.split(/\s+/);
  const pair = PAIR[head.replace(/^و/u, "")];
  const count = pair ? 2 : wordNumber(head.replace(/[x×]$/u, ""));
  let quantity = count;
  let name = rest.join(" ").replace(/^[x×]\s*/u, "");
  if (count === undefined) {
    // «ماء 20 كرتونة», «ماء × 20»
    const after = new RegExp(`^(.+?)\\s*[x×:\\-]?\\s+(\\d{1,5})(?:\\s+${UNIT_WORDS})?$`, "u").exec(text);
    if (!after) return null;
    quantity = Number(after[2]);
    name = after[1]!;
  }
  const bare = name.replace(UNIT_FIRST, "").trim();
  const unit = Boolean(pair) || bare !== name.trim() || new RegExp(`\\s${UNIT_WORDS}$`, "u").test(text);
  return bare.length >= 2 && Number.isInteger(quantity) && quantity! >= 1 && quantity! <= 100_000 ? { quantity: quantity!, name: bare.slice(0, 80), unit } : null;
}

/** Pure: the list a shop asked for. Without the word «طلبية» or the shop's name, two counted packs make a list. */
export function supplyListOf(message: string): { items: SupplyItem[]; unclear: string[] } | null {
  const text = fold(message);
  const asked = ASKED.test(text) ? text.replace(ASKED, "") : FOR_SHOP.test(text) ? text.replace(FOR_SHOP, "") : null;
  const body = (asked ?? text.replace(WANT, "")).trim();
  if (!body) return asked === null ? null : { items: [], unclear: [] };
  const segments = body.split(/[\n،,؛;+]+|\s+و\s*(?=\d)/u).map((part) => part.trim()).filter(Boolean);
  const read = segments.map((segment) => ({ segment, item: itemOf(segment) }));
  const items = read.flatMap(({ item }) => (item ? [item] : []));
  if (asked === null && (items.length < 2 || items.length !== read.length || !items.every((item) => item.unit))) return null;
  return { items: items.map(({ quantity, name }) => ({ quantity, name })), unclear: read.filter(({ item }) => !item).map(({ segment }) => segment) };
}

export async function executeSupplyOrderTurn(input: { conversationId: string; message: string; market: Awaited<ReturnType<typeof marketFor>>; actorId: string }): Promise<{ tool: string; version: number; result: ToolResult } | null> {
  if (!combinedOrderOn()) return null;
  const list = supplyListOf(input.message);
  if (!list) return null;
  const unclear = list.unclear.length ? [`لم أفهم كمية: ${list.unclear.slice(0, 5).map((part) => `«${part.slice(0, 30)}»`).join("، ")}. اكتبها مثل «10 كراتين شاي».`] : [];
  const extra = list.items.length > MAX_SUPPLY_ITEMS ? [`قرأت أول ${MAX_SUPPLY_ITEMS} منتجًا؛ أرسل الباقي في طلبية ثانية.`] : [];
  if (!list.items.length) return supplyReply("ما الذي تحتاجه لمحلك؟", [...unclear, "اكتب المنتجات بكمياتها في رسالة واحدة، مثل: طلبية: 20 كرتونة ماء، 10 كراتين عصير، 5 شاي."]);
  const plan = await planSupply({ actorId: input.actorId, market: input.market, conversationId: input.conversationId, items: list.items });
  return plannedReply(plan, [...unclear, ...extra]);
}

export function supplyReply(title: string, lines: string[], supplyOrder?: string) {
  const control = ProductControlPayload.parse({ view: "CONTROL_NOTICE", tone: supplyOrder ? "INFO" : "UNAVAILABLE", title, lines: lines.slice(0, 6).map((line) => line.slice(0, 240)), ...(supplyOrder ? { supplyOrder } : {}) });
  return { tool: "productControl", version: 1, result: { kind: "SURFACE", surface: "CONTROL_NOTICE", resultSetId: randomUUID(), prompt: [title, ...lines].join(" "), query: {}, listings: [], control } as ToolResult };
}

/** The card for a plan just stored, with what nobody can supply said plainly. */
export function plannedReply(plan: Awaited<ReturnType<typeof planSupply>>, more: string[] = [], changed?: string) {
  const missing = plan.planned.filter((item) => !item.listingIds.length).map((item) => `${item.quantity} ${item.name}`);
  const notes = [
    ...(missing.length ? [`لا مورد يستطيع توفيره الآن بهذه الكمية: ${missing.join("، ")}.`] : []),
    ...more,
    ...(plan.tradersOnly ? [TRADERS_ONLY_LINE] : []),
  ];
  if (!plan.id) return supplyReply("لم أجد موردًا لهذه الطلبية", notes);
  return supplyReply("طلبيتك جاهزة للمراجعة", [...(changed ? [changed] : []), "راجع المورد والكمية لكل منتج، ثم أرسل. تدفع لكل مورد مباشرة بعد قبوله.", ...notes], plan.id);
}
