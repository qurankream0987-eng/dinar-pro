/**
 * Wholesale terms stated in the sell conversation (plan item «أسعار الجملة بالشرائح»):
 *   «الجملة: 10 قطع بـ 4، 50 بـ 3.5», «سعر الجملة 20 حبة ب 3», «الحد الأدنى للطلب 5»,
 *   «احذف أسعار الجملة».
 * Seller text only (never model output). The terms are checked by the same rule the listing API
 * applies (`wholesaleTermsProblem`); the server checks them again, at the market's precision,
 * when the draft is published.
 */
import { wholesaleTermsProblem } from "../lib/offer-metadata";

export type WholesaleTier = { minQuantity: number; unitPrice: string };
export type WholesaleEdit = { field: "wholesale"; tiers?: WholesaleTier[]; minOrderQuantity?: number; clear?: boolean };

const ARABIC_DIGITS: Record<string, string> = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9", "٫": "." };
const normalize = (text: string) =>
  text
    .replace(/[٠-٩٫]/g, (digit) => ARABIC_DIGITS[digit] ?? digit)
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/\s+/g, " ")
    .trim();

const WHOLESALE_WORD = /(?:^|\s)و?(?:سعر\s+|اسعار\s+)?(?:ال|بال)?جمل[ةه](?:\s|$|[:：،,])|wholesale/i;
const MIN_ORDER = /(?:الحد\s+الادني|اقل\s+كمي[ةه]|حد\s+ادني)(?:\s+(?:للطلب|للشراء|للبيع))?\s*[:：]?\s*(\d{1,6})/;
const CLEAR = /(?:احذف|الغ|الغي|شيل|بدون)\s+(?:اسعار\s+|سعر\s+)?(?:ال)?جمل[ةه]/;
const UNIT = "(?:قطع[ةه]?|حب[ةه]|حبات|وحد[ةه]|وحدات|كرتون[ةه]?|كراتين|علب[ةه]?|pcs|pieces|units)";
const TIER = new RegExp(`(\\d{1,6})\\s*${UNIT}?\\s*(?:\\+|او\\s+اكثر|فاكثر|فما\\s+فوق)?\\s*(?:بـ|ب|=|:|：|بسعر|سعر)\\s*(\\d+(?:\\.\\d+)?)`, "g");

/** The wholesale edit a seller message states, or undefined when it states none. */
export function wholesaleEdit(message: string): WholesaleEdit | undefined {
  const text = normalize(message);
  if (CLEAR.test(text)) return { field: "wholesale", clear: true };
  const min = MIN_ORDER.exec(text);
  const tiers: WholesaleTier[] = [];
  if (WHOLESALE_WORD.test(text)) {
    // Only the part after the wholesale word holds tiers («الجملة: 10 ب 4»), so a retail price
    // earlier in the sentence is not read as a tier.
    const start = text.search(WHOLESALE_WORD);
    for (const match of text.slice(start).replace(MIN_ORDER, " ").matchAll(TIER))
      tiers.push({ minQuantity: Number(match[1]), unitPrice: match[2]! });
  }
  if (!tiers.length && !min) return undefined;
  return { field: "wholesale", ...(tiers.length ? { tiers } : {}), ...(min ? { minOrderQuantity: Number(min[1]) } : {}) };
}

export function describeWholesale(draft: { wholesaleTiers?: WholesaleTier[]; minOrderQuantity?: number }): string | null {
  const parts = (draft.wholesaleTiers ?? []).map((tier) => `${tier.minQuantity}+ بـ ${tier.unitPrice}`);
  if (draft.minOrderQuantity) parts.push(`الحد الأدنى ${draft.minOrderQuantity}`);
  return parts.length ? parts.join("، ") : null;
}

/** Applies the edit to the draft when the terms are valid; the reply says what changed or why not. */
export function applyWholesaleEdit(
  draft: { wholesaleTiers?: WholesaleTier[]; minOrderQuantity?: number; unitPrice?: string; pricingMode?: string },
  edit: WholesaleEdit,
): { ok: boolean; ack: string } {
  if (edit.clear) {
    delete draft.wholesaleTiers;
    delete draft.minOrderQuantity;
    return { ok: true, ack: "حذفت أسعار الجملة والحد الأدنى من المسودة." };
  }
  const tiers = edit.tiers ?? draft.wholesaleTiers ?? [];
  const minOrderQuantity = edit.minOrderQuantity ?? draft.minOrderQuantity;
  const price = draft.unitPrice !== undefined ? Number(draft.unitPrice) : NaN;
  const problem = wholesaleTermsProblem({
    tiers,
    minOrderQuantity: minOrderQuantity ?? null,
    pricingMode: draft.pricingMode ?? "FIXED",
    unitPriceMinor: Number.isFinite(price) && price > 0 ? Math.round(price * 1000) : null,
    scale: 3,
  });
  if (problem) return { ok: false, ack: `${problem} لم يتغير شيء.` };
  if (tiers.length) draft.wholesaleTiers = [...tiers].sort((a, b) => a.minQuantity - b.minQuantity);
  if (minOrderQuantity !== undefined) draft.minOrderQuantity = minOrderQuantity;
  return { ok: true, ack: `سجّلت شروط الجملة: ${describeWholesale(draft)}. سعر القطعة يبقى ${draft.unitPrice}، وتُتفق الكمية مع المشتري مباشرة.` };
}
