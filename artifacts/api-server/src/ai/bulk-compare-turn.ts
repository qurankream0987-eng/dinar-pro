/**
 * «قارن أسعار الجملة لـ 50 كرسي», «أرخص مورد لـ 100 كوب», «كم سعر 50 كرسي جملة؟» typed or spoken: the search,
 * the tier prices and the totals are code; the answer is one card the buyer reads at a glance (DINAR_BULK_COMPARE).
 */
import { randomUUID } from "node:crypto";
import { ProductControlPayload } from "@workspace/api-zod/conversation-runtime";
import { bulkCompare, bulkCompareOn, supplierCompareOn, type BulkQuote } from "../lib/bulk-compare";
import type { marketFor } from "../lib/markets";
import type { ToolResult } from "./tool-registry";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Turn = { tool: string; version: number; result: ToolResult };

export const fold = (raw: string) => raw.trim().replace(/[أإآ]/gu, "ا").replace(/ة/gu, "ه").replace(/ى/gu, "ي").replace(/[\u064B-\u0652\u0640]/gu, "").replace(/[٠-٩]/gu, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace(/^(?:جاسم|يا\s+جاسم)\s+/u, "").replace(/[؟?.!]+$/u, "");
const PATTERNS = [
  /^(?:قارن(?:\s*لي)?\s+)?(?:اسعار|سعر)\s+(?:ال)?جمله\s+(?:ل|لـ|لل|عن|على)?\s*(\d{1,6})\s+(.+)$/u,
  /^(?:ارخص|افضل)\s+(?:مورد|موردين|تاجر\s+جمله)\s+(?:ل|لـ|لل)?\s*(\d{1,6})\s+(.+)$/u,
  /^(?:كم\s+)?سعر\s+(\d{1,6})\s+(.+?)\s+(?:بال)?جمله$/u,
  /^(?:ابي|بدي|اريد|ابغي)\s+(\d{1,6})\s+(.+?)\s+(?:بال)?جمله(?:\s+قارن(?:\s+(?:ال)?موردين)?)?$/u,
];

/** «كرتونة», «كراتين»… say how it is counted, not what it is (DINAR_SUPPLIER_COMPARE). */
export const UNIT_WORDS = "(?:كرتونه|كرتون|كراتين|كرتونات|صندوق|صناديق|شوال|شوالات|كيس|اكياس|ربطه|ربطات|شده|شدات|علبه|علب|حبه|حبات|قطعه|قطع|وحده|وحدات|كيلو|دزينه|درزن)";
const SUPPLIER_PATTERNS = [
  /^قارن(?:\s*لي)?\s+(?:ال)?(?:موردين|موزعين)\s+(?:ل|لـ|لل|على|عن)?\s*(\d{1,6})\s+(.+)$/u,
  /^قارن(?:\s*لي)?\s+(\d{1,6})\s+(.+?)\s+(?:بين|عند)\s+(?:ال)?(?:موردين|موزعين)$/u,
];

/** Pure: the quantity and the product a sentence asks to compare, if it asks. */
export function bulkIntentOf(message: string, suppliers = supplierCompareOn()): { quantity: number; query: string } | null {
  const text = fold(message);
  for (const pattern of suppliers ? [...PATTERNS, ...SUPPLIER_PATTERNS] : PATTERNS) {
    const match = pattern.exec(text);
    if (match && Number(match[1]) >= 2) return { quantity: Number(match[1]), query: suppliers ? match[2]!.trim().replace(new RegExp(`^${UNIT_WORDS}\\s+(?:من\\s+)?(?=\\S)`, "u"), "") : match[2]!.trim() };
  }
  return null;
}

export const TRADERS_ONLY_LINE = "يوجد سعر جملة لأصحاب ملف نشاط تجاري. قل «عندي متجر» لإنشائه، دون سجل موثّق.";

const lineOf = (quote: BulkQuote, index: number, quantity: number, suppliers: boolean) => {
  const limits = [suppliers && quote.stockUnstated ? "لم يذكر المخزون" : null, quote.short !== null ? `المتوفر ${quote.short} فقط` : null, quote.minimum > quantity ? `أقل كمية ${quote.minimum}` : null].filter(Boolean).join("، ");
  return `${index + 1}. ${quote.seller}${suppliers ? `، «${quote.title.slice(0, 60)}»` : ""}${quote.area ? ` (${quote.area})` : ""}: ${quote.total} ${quote.currency} للكل، ${quote.unit} للقطعة${quote.tier ? " بسعر الجملة" : ""}${quote.delivery ? "، يوصّل" : ""}${limits ? `، ${limits}` : ""}.`;
};

export async function executeBulkCompareTurn(input: { message: string; market: Market; actorId: string }, env: NodeJS.ProcessEnv = process.env): Promise<Turn | null> {
  if (!bulkCompareOn(env)) return null;
  const intent = bulkIntentOf(input.message);
  if (!intent) return null;
  const { ranked, looked, tradersOnly } = await bulkCompare({ market: input.market, viewerId: input.actorId, ...intent });
  const suppliers = supplierCompareOn(env);
  const codes = ranked.map((quote) => quote.barcode);
  const same = suppliers && ranked.length > 1 && codes[0] !== undefined && codes.every((code) => code === codes[0]);
  const title = ranked.length ? `${intent.quantity} ${intent.query}: ${ranked.length === 1 ? "مورد واحد" : `${ranked.length} موردين`} من الأرخص` : `لم أجد موردًا لـ«${intent.query}» بسعر معلن`;
  const lines = ranked.length
    ? [...ranked.map((quote, index) => lineOf(quote, index, intent.quantity, suppliers)), `${same ? "المنتج نفسه عند الجميع بحسب الباركود. " : suppliers && ranked.length > 1 ? "قد تختلف التعبئة بين الموردين؛ راجع اسم المنتج. " : ""}السعر من صفحة كل بائع الآن، وأجرة التوصيل ليست ضمنه.`]
    : [looked ? "وجدت عروضًا بلا سعر ثابت؛ اسأل البائع أو قدّم عرض سعر." : "جرّب اسمًا آخر للمنتج."];
  if (tradersOnly) lines.push(`${lines.pop()} ${TRADERS_ONLY_LINE}`);
  const control = ProductControlPayload.parse({ view: "CONTROL_NOTICE", tone: ranked.length ? "INFO" : "UNAVAILABLE", title, lines: lines.slice(0, 6).map((line) => line.slice(0, 240)) });
  return { tool: "productControl", version: 1, result: { kind: "SURFACE", surface: "CONTROL_NOTICE", resultSetId: randomUUID(), prompt: [title, ...lines].join(" "), query: {}, listings: [], control } };
}
