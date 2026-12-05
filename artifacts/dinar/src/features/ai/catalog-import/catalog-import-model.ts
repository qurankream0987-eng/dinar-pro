/**
 * Pure helpers for the PDF catalog import card (no React): labels, what can be saved, and the
 * honest report text. The server decides validity; this only explains what it returned.
 */
import type { CatalogImportBlocker, CatalogImportItemView, CatalogImportReport, CatalogImportView } from "@workspace/api-zod/catalog-import";

export const BLOCKER_TEXT: Record<CatalogImportBlocker, string> = {
  NAME_MISSING: "الاسم ناقص",
  PRICE_MISSING: "لا يوجد سعر في الملف",
  PRICE_ON_REQUEST: "السعر «عند الطلب»: اكتب السعر",
  PRICE_UNREADABLE: "رقم السعر غير واضح: اكتب السعر",
  MULTIPLE_PRICES: "أكثر من سعر في السطر: اختر السعر الصحيح",
  CURRENCY_UNCLEAR: "العملة غير محددة",
  CURRENCY_MISMATCH: "العملة تختلف عن عملة سوقك (لا أحوّل الأسعار)",
  OPTION_PRICE_UNCLEAR: "سعر أحد الخيارات غير واضح",
  OPTIONS_DISABLED: "خيارات المنتجات غير مفعّلة حاليًا",
  PRICE_TOO_HIGH: "السعر أكبر مما يقبله جاسم لمنتج واحد: راجعه",
  OPTION_PRICE_TOO_HIGH: "سعر أحد الخيارات أكبر من المسموح: راجعه",
};

const SKIP_TEXT: Record<string, string> = {
  ...BLOCKER_TEXT,
  ALREADY_SAVED: "محفوظ سابقًا",
  REMOVED: "محذوف من القائمة",
  NOT_FOUND: "غير موجود",
  IMAGE_NOT_KEPT: "حُفظ المنتج لكن تعذر حفظ صورته",
  POSSIBLE_DUPLICATE: "قد يكون مكررًا: اختره بنفسك إن كان منتجًا آخر",
  SAVE_FAILED: "تعذر حفظه؛ لم يتغير شيء فيه، حاول مرة أخرى",
};
export const skipReasonText = (reason: string) => SKIP_TEXT[reason] ?? reason;

export const NOTE_TEXT: Record<string, (note: { page?: number; text?: string; count?: number }) => string> = {
  CURRENCY_STATEMENT: (note) => `الملف يذكر العملة: «${note.text ?? ""}»`,
  ADDONS_UNATTACHED: (note) => `إضافات في الصفحة ${note.page ?? "?"} لم أعرف لأي منتج تتبع، فلم أربطها.`,
  IMAGES_UNATTACHED: (note) => `${note.count ?? ""} صورة لم يتضح لأي منتج تعود، فلم أربطها.`.trim(),
  IMAGES_SKIPPED: (note) => `لم أحتفظ بـ ${note.count ?? ""} صورة من الملف لأنها تتجاوز حدّ الصور للملف الواحد؛ أضف صور هذه المنتجات من صفحة المنتج.`,
  EXPIRED: () => "مرّت 7 أيام دون مراجعة فأغلقتُ هذا الاستيراد وحذفتُ نسخة الملف. لم يُحفظ شيء لم توافق عليه؛ أرسل الملف من جديد إن أردت.",
  NO_TEXT: () => "صفحات بلا نص قابل للقراءة (ممسوحة ضوئيًا)؛ لم أختلق منها شيئًا.",
};

export const pendingItems = (view: CatalogImportView) => view.items.filter((item) => item.state === "PENDING");
export const readyItems = (view: CatalogImportView) => pendingItems(view).filter((item) => item.blockers.length === 0);

/** Selected ids that can actually be saved now (selection survives refreshes; stale ids drop). */
export function savableSelection(view: CatalogImportView, selected: ReadonlySet<string>) {
  return readyItems(view).filter((item) => selected.has(item.id)).map((item) => item.id);
}

/** Default selection: every ready item except likely duplicates (the merchant opts those in). */
export function defaultSelection(view: CatalogImportView) {
  return new Set(readyItems(view).filter((item) => !item.duplicate).map((item) => item.id));
}

export function priceText(item: Pick<CatalogImportItemView, "price">) {
  if (!item.price) return "بلا سعر";
  if (item.price.amount === "") return `«${item.price.raw}» (غير واضح)`;
  return `${item.price.amount} ${item.price.currency ?? item.price.currencyRaw ?? ""}`.trim();
}

export function reportText(report: CatalogImportReport) {
  const lines: string[] = [];
  const saved = report.saved.length;
  lines.push(saved ? `حُفظ ${saved} ${saved === 1 ? "منتج" : "منتجات"} كمسودات غير منشورة.` : "لم يُحفظ أي منتج.");
  const skipped = report.skipped.filter((entry) => !entry.reasons.includes("IMAGE_NOT_KEPT"));
  if (skipped.length) lines.push(`لم يُحفظ ${skipped.length}: ${skipped.map((entry) => `«${entry.name || entry.itemId}» (${entry.reasons.map(skipReasonText).join("، ")})`).join("؛ ")}.`);
  const noImage = report.skipped.filter((entry) => entry.reasons.includes("IMAGE_NOT_KEPT"));
  if (noImage.length) lines.push(`حُفظ بلا صورة: ${noImage.map((entry) => `«${entry.name}»`).join("، ")}.`);
  return lines.join(" ");
}

/** Arabic-Indic digits and "٫" accepted from the merchant; the server receives ASCII. */
export function normalizeAmountInput(value: string) {
  const ascii = value
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٫,]/g, ".");
  return /^\d{1,9}(?:\.\d{1,3})?$/.test(ascii) ? ascii : undefined;
}
