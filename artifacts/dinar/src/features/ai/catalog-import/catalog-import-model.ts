/**
 * Pure helpers for the PDF catalog import card (no React): labels, what can be published, the
 * product-card preview and the honest report text. The server decides validity and publication;
 * this only explains what it returned. A preview card is never proof of publication: only an item
 * the server reports PUBLISHED (with its listing id) is shown as live.
 */
import type { CatalogImportBlocker, CatalogImportItemView, CatalogImportReport, CatalogImportView } from "@workspace/api-zod/catalog-import";
import type { Offer } from "@/lib/marketplace";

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
  CATEGORY_MISSING: "اختر التصنيف",
  AREA_MISSING: "اكتب المنطقة",
  FULFILMENT_MISSING: "اختر طريقة التسليم",
  DESCRIPTION_TOO_SHORT: "اكتب وصفًا (10 أحرف على الأقل)",
  WHOLESALE_INVALID: "أسعار الكميات أو الحد الأدنى غير متسقة مع السعر",
  OUT_OF_STOCK: "الكمية في الملف صفر",
};

const SKIP_TEXT: Record<string, string> = {
  ...BLOCKER_TEXT,
  ALREADY_SAVED: "محفوظ سابقًا مسودة",
  ALREADY_PUBLISHED: "منشور سابقًا",
  REMOVED: "محذوف من القائمة",
  NOT_FOUND: "غير موجود",
  IMAGE_NOT_KEPT: "نُشر المنتج لكن تعذر حفظ صورته",
  POSSIBLE_DUPLICATE: "قد يكون مكررًا: اختره بنفسك إن كان منتجًا آخر",
  SAVE_FAILED: "تعذر حفظه؛ لم يتغير شيء فيه، حاول مرة أخرى",
  PUBLISH_REFUSED: "رُفض النشر",
  LARGE_CHANGE: "السعر يتغير بأكثر من النصف: حدّده بنفسك إن كان صحيحًا",
  UPDATE_REFUSED: "لم يُحدّث",
  UPDATE_FAILED: "تعذر تحديثه الآن؛ لم يتغير فيه شيء، حاول مرة أخرى",
  PUBLISH_FAILED: "تعذر نشره الآن؛ لم يُنشر شيء منه، حاول مرة أخرى",
};
export const skipReasonText = (reason: string) => SKIP_TEXT[reason] ?? reason;

export const NOTE_TEXT: Record<string, (note: { page?: number; text?: string; count?: number }) => string> = {
  CURRENCY_STATEMENT: (note) => `الملف يذكر العملة: «${note.text ?? ""}»`,
  ADDONS_UNATTACHED: (note) => `إضافات في الصفحة ${note.page ?? "?"} لم أعرف لأي منتج تتبع، فلم أربطها.`,
  IMAGES_UNATTACHED: (note) => `${note.count ?? ""} صورة لم يتضح لأي منتج تعود، فلم أربطها.`.trim(),
  IMAGES_SKIPPED: (note) => `لم أحتفظ بـ ${note.count ?? ""} صورة من الملف لأنها تتجاوز حدّ الصور للملف الواحد؛ أضف صور هذه المنتجات من صفحة المنتج.`,
  EXPIRED: () => "مرّت 7 أيام دون مراجعة فأغلقتُ هذا الاستيراد وحذفتُ نسخة الملف. لم يُحفظ شيء لم توافق عليه؛ أرسل الملف من جديد إن أردت.",
  NO_TEXT: (note) => `صفحات بلا نص قابل للقراءة${note.text ? ` (${note.text})` : ""}؛ لم أختلق منها شيئًا.`,
  COLUMNS_IGNORED: (note) => `أعمدة لم أعرفها فلم أستخدمها: ${note.text ?? ""}.`,
  ROWS_SKIPPED: (note) => `قرأت أول 500 منتج، وبقي ${note.count ?? ""} لم أقرأه. أرسل الباقي في ملف آخر.`,
  WHOLESALE_NO_QUANTITY: (note) => `${note.count ?? ""} سعر جملة بلا كمية واضحة، فلم أستخدمه. سمِّ العمود بالكمية مثل «سعر 10+».`,
  ROWS_UNCHANGED: (note) => `${note.count ?? ""} مطابق لما عندك، فلا يحتاج تحديثًا.`,
  ROWS_UNKNOWN: (note) => `${note.count ?? ""} صف لا يطابق أي منتج عندك وليس فيه ما يكفي لمنتج جديد، فلم أستخدمه.`,
  ROWS_REPEATED: (note) => `${note.count ?? ""} صف مكرر لمنتج ورد قبله في الملف؛ أخذت الأول.`,
  PHOTOS_UNMATCHED: (note) => `${note.count ?? ""} صورة لا يطابق اسمها باركود أو رمز أي منتج: ${note.text ?? ""}.`,
  PHOTO_LINKS_FAILED: (note) => `${note.count ?? ""} رابط صورة لم يفتح لي صورة؛ أضف صورها بنفسك.`,
  OCR_PAGES: (note) => `قرأت ${note.count ?? ""} صفحة ممسوحة ضوئيًا (${note.text ?? ""}) بالتعرّف على النص؛ راجع أسماءها وأسعارها قبل النشر.`,
};

/** The supplier's own terms under a product: «10+: 4.000 · أقل طلب 5 · المتوفر 200». */
export function tradeText(trade: CatalogImportItemView["trade"]) {
  if (!trade) return "";
  return [
    ...(trade.tiers ?? []).map((tier) => `${tier.minQuantity}+ بسعر ${tier.unitPrice}`),
    trade.minOrder ? `أقل طلب ${trade.minOrder}` : "",
    trade.stock !== undefined ? `المتوفر ${trade.stock}` : "",
    trade.unit ? `الوحدة: ${trade.unit}` : "",
    trade.barcode ? `الباركود ${trade.barcode}` : "",
  ].filter(Boolean).join(" · ");
}

export const pendingItems = (view: CatalogImportView) => view.items.filter((item) => item.state === "PENDING" && !item.update);
/** Rows that change a product the merchant already has; one tap applies those with no problem and no large jump. */
export const updateItems = (view: CatalogImportView) => view.items.filter((item) => item.update);
export const safeUpdate = (item: CatalogImportItemView) => item.state === "PENDING" && Boolean(item.update) && !item.update!.problem && !item.update!.large;

/** «السعر 3.100 ← 2.900 · المخزون 200 ← 0 (نفد)»: what one row changes. */
export function updateText(update: NonNullable<CatalogImportItemView["update"]>, currency: string) {
  return [
    update.price ? `السعر من ${update.price.from ?? "بلا سعر"} إلى ${update.price.to} ${currency}` : "",
    update.stock ? (update.stock.to === 0 ? "نفد: سيتوقف عرضه" : `المخزون من ${update.stock.from ?? "غير محدد"} إلى ${update.stock.to}`) : "",
    update.terms ? "أسعار الكميات أو أقل طلب" : "",
  ].filter(Boolean).join(" · ");
}
export const UPDATE_PROBLEM: Record<string, string> = {
  PRICE_UNREADABLE: "رقم السعر في الملف غير واضح",
  CURRENCY_UNCLEAR: "العملة غير محددة في الملف",
  CURRENCY_MISMATCH: "عملة الملف تختلف عن عملة سوقك (لا أحوّل الأسعار)",
  WHOLESALE_INVALID: "أسعار الكميات لا تتفق مع السعر",
};
export const readyItems = (view: CatalogImportView) => pendingItems(view).filter((item) => item.blockers.length === 0);

/** Selected ids that can actually be published now (selection survives refreshes; stale ids drop). */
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

/** A report as stored (older reports have no `published`, the earliest had only `saved`). */
type ReportLike = Omit<CatalogImportReport, "published" | "saved"> & Partial<Pick<CatalogImportReport, "published" | "saved">>;

export function reportText(report: ReportLike) {
  const lines: string[] = [];
  const published = report.published?.length ?? 0;
  const saved = report.saved?.length ?? 0;
  if (published) lines.push(`نُشر ${published} ${published === 1 ? "منتج" : "منتجات"} في متجرك ويظهر للمشترين الآن.`);
  if (saved) lines.push(`حُفظ ${saved} ${saved === 1 ? "منتج مسودةً" : "منتجات مسودات"} غير منشورة لأنها بلا صورة؛ أضف صورة من «منتجاتي» ثم انشرها.`);
  const updated = report.updated?.length ?? 0;
  if (updated) lines.push(`حُدّث ${updated} ${updated === 1 ? "منتج" : "منتجات"} في متجرك الآن.`);
  const applied = Array.isArray(report.updated);
  if (applied && !updated) lines.push("لم يُحدّث أي منتج.");
  if (!applied && !published && !saved) lines.push("لم يُنشر أي منتج.");
  const skipped = report.skipped.filter((entry) => !entry.reasons.includes("IMAGE_NOT_KEPT"));
  if (skipped.length)
    lines.push(
      `${applied ? "بقي دون تحديث" : "لم يُنشر"} ${skipped.length}: ${skipped
        .map((entry) => `«${entry.name || entry.itemId}» (${[...entry.reasons.map(skipReasonText), ...(entry.message ? [entry.message] : [])].join("، ")})`)
        .join("؛ ")}.`,
    );
  const noImage = report.skipped.filter((entry) => entry.reasons.includes("IMAGE_NOT_KEPT"));
  if (noImage.length) lines.push(`نُشر بلا صورة: ${noImage.map((entry) => `«${entry.name}»`).join("، ")}.`);
  return lines.join(" ");
}

/** The amount the listing would carry (the item's price, or the cheapest priced variant). */
export function baseAmount(item: Pick<CatalogImportItemView, "price" | "options">) {
  if (item.price?.amount) return item.price.amount;
  const variants = item.options.find((group) => group.pricedVariants);
  const amounts = variants?.values.map((value) => value.price?.amount).filter((amount): amount is string => Boolean(amount)) ?? [];
  if (!variants || amounts.length !== variants.values.length) return null;
  return amounts.reduce((min, amount) => (Number(amount) < Number(min) ? amount : min));
}

/**
 * The item as the marketplace product card shows it. The id is the real listing id only once the
 * server published it; before that it is a preview id that opens nothing.
 */
export function previewOffer(item: CatalogImportItemView, importId: string, currency: string, sellerName = ""): Offer {
  const live = item.state === "PUBLISHED" && item.listingId;
  return {
    id: live ? item.listingId! : `catalog-preview-${item.id}`,
    title: item.name || "بلا اسم",
    description: item.description ?? "",
    category: item.category?.label ?? "",
    categoryId: item.category?.id,
    area: item.area ?? "",
    unitPrice: baseAmount(item),
    pricingMode: "FIXED",
    currency,
    availableQuantity: null,
    reservedQuantity: 0,
    inventoryMode: "UNLIMITED",
    fulfilmentType: item.fulfilmentType ?? "PICKUP",
    sellerName,
    rating: 0,
    reviewCount: 0,
    imageUrl: item.hasImage ? `/api/catalog-imports/${encodeURIComponent(importId)}/items/${encodeURIComponent(item.id)}/image` : "",
    imageUrls: [],
    contactPhone: null,
    status: live ? "PUBLISHED" : "DRAFT",
  } as unknown as Offer;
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

/** The confirmation before approval: what becomes public now, and what is kept as a draft (no photo). */
export function publishConfirmText(count: number, drafts: number) {
  const live = count - drafts;
  const parts: string[] = [];
  if (live) parts.push(`سيُنشر ${live} ${live === 1 ? "منتج" : "منتجات"} في متجرك ويظهر للمشترين فورًا.`);
  if (drafts) parts.push(`${drafts === 1 ? "منتج بلا صورة يُحفظ" : `${drafts} منتجات بلا صور تُحفظ`} مسودةً حتى تضيف صورة.`);
  return `${parts.join(" ")} توافق؟`;
}
