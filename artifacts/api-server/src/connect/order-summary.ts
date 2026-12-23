/**
 * Connect shopping P3 (DINAR_CONNECT_ORDER_SUMMARY): one summary card before the confirmation — the
 * items, the choices, the quantities and the store's own published prices, the store's delivery and
 * total when its own quote states them. Pure; nothing here is a charge or a final price.
 *
 *   - A line total is the store's published unit price × the quantity (labelled as computed).
 *   - The sum is shown only when every price is known and in one currency; otherwise «غير متوفر».
 *   - Delivery and total from the store's quote are the store's words, bounded; never invented.
 */
import { ComposedSurfaceSchema, type ComposedSurface } from "@workspace/api-zod/surface-composition";

export function connectOrderSummaryEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_ORDER_SUMMARY?.trim().toLowerCase() === "true";
}

export type SummaryLine = { title: string; choices?: string; quantity: number; unit: { amountMinor: number; currency: string; scale: number } | null };

const money = (amountMinor: number, currency: string, scale: number) => `${(amountMinor / 10 ** scale).toFixed(scale)} ${currency}`;

const said = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value).trim().slice(0, 60) || null : null);

/** Pure: delivery and total as the store's own quote states them (first known field of each). */
export function storeQuoteFigures(data: unknown): { delivery: string | null; total: string | null; eta: string | null } {
  if (!data || typeof data !== "object" || Array.isArray(data)) return { delivery: null, total: null, eta: null };
  const record = data as Record<string, unknown>;
  const currency = said(record.currency ?? record.currencyCode);
  const pick = (keys: string[]) => {
    for (const key of keys) {
      const value = said(record[key]);
      if (value) return /^\d+(?:\.\d+)?$/.test(value) && currency ? `${value} ${currency}` : value;
    }
    return null;
  };
  return {
    delivery: pick(["deliveryFee", "delivery_fee", "shippingFee", "shipping_fee", "delivery", "shipping"]),
    total: pick(["total", "grandTotal", "grand_total", "totalPrice", "total_price"]),
    eta: pick(["eta", "etaMinutes", "deliveryTime", "delivery_time"]),
  };
}

/** Pure: the summary card, validated; undefined if it cannot be shown truthfully. */
export function orderSummarySurface(input: { businessName: string; lines: SummaryLine[]; quote: unknown | null }): ComposedSurface | undefined {
  if (!input.lines.length || input.lines.length > 6) return undefined;
  const figures = storeQuoteFigures(input.quote);
  const lines = input.lines.map((line) => ({
    label: `${line.title}${line.choices ? ` (${line.choices})` : ""} × ${line.quantity}`.slice(0, 80),
    value: line.unit ? money(line.unit.amountMinor * line.quantity, line.unit.currency, line.unit.scale) : "غير متوفر",
    ...(line.unit ? { source: "DINAR_DERIVED" as const } : {}),
  }));
  const units = input.lines.map((line) => line.unit);
  const known = units.every((unit): unit is NonNullable<typeof unit> => unit !== null);
  const one = known && units.every((unit) => unit.currency === units[0]!.currency && unit.scale === units[0]!.scale);
  const sum = one ? money(input.lines.reduce((total, line) => total + line.unit!.amountMinor * line.quantity, 0), units[0]!.currency, units[0]!.scale) : "غير متوفر";
  const parsed = ComposedSurfaceSchema.safeParse({
    version: 1,
    label: "ملخص الطلب",
    size: "MEDIUM",
    state: "READY",
    testId: "connect-order-summary",
    sections: [
      { type: "header", title: `ملخص طلبك من «${input.businessName.slice(0, 80)}»`, source: "أسعار المتجر المنشورة" },
      {
        type: "money",
        lines: [
          ...lines,
          { label: "التوصيل (حسب المتجر)", value: figures.delivery ?? "يحدده المتجر" },
          ...(figures.eta ? [{ label: "المدة (حسب المتجر)", value: figures.eta }] : []),
        ].slice(0, 8),
        total: figures.total ? { label: "الإجمالي (حسب المتجر)", value: figures.total, verified: false } : { label: "مجموع أسعار المنتجات", value: sum, verified: false, ...(one ? { source: "DINAR_DERIVED" as const } : {}) },
        disclosure: "الإجمالي النهائي والتوصيل يحددهما المتجر عند ردّه. الدفع لدى المتجر، لا لدى جاسم.",
      },
      { type: "notice", tone: "INFO", text: "لن يُرسل شيء إلى المتجر قبل أن تؤكد في بطاقة التأكيد." },
    ],
  });
  return parsed.success ? parsed.data : undefined;
}
