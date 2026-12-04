/**
 * P2.4 — payment recommendations by product kind and country (owner decision, Phase 2 item 4).
 *
 * Jassim suggests, never imposes:
 *   - candidates are only the methods the seller accepts for this order that are usable here
 *     (catalog-negotiable in the order's country, COD only where the seller covers delivery);
 *   - the product kind is read from the listing itself (the seller's category, then the words of
 *     the title the seller or the photo analysis already filled in) — the seller is never asked;
 *   - countries come from the order's market and each party's declared account country only (no
 *     location guessing). When the buyer's country differs, a local instant scheme of the order's
 *     country (CliQ, Wamd, KNET, …) is not offered as something the buyer can use, and an
 *     international transfer is offered with its unknowns stated: no fee or exchange rate invented;
 *   - user-declared or unreviewed methods are listed but never recommended;
 *   - the recommendation is a reason plus a choice for the buyer; nothing is agreed by it.
 * Money always moves directly between the parties; Jassim receives, holds and transfers nothing.
 */
export type DealKind = "PHONE" | "ELECTRONICS" | "VEHICLE" | "REAL_ESTATE" | "FURNITURE" | "GENERAL";
export const DEAL_KIND_LABELS_AR: Record<DealKind, string> = {
  PHONE: "هاتف",
  ELECTRONICS: "جهاز إلكتروني",
  VEHICLE: "سيارة",
  REAL_ESTATE: "عقار",
  FURNITURE: "أثاث",
  GENERAL: "منتج",
};

export type ItemSignals = { title: string; categoryId?: string | null; category?: string | null; description?: string | null };

const WORDS: readonly (readonly [DealKind, RegExp])[] = [
  ["REAL_ESTATE", /عقار|شق[ةه]|شقق|منزل|بيت\s|فيلا|ڤيلا|أرض\s|ارض\s|قطع[ةه] ارض|قطع[ةه] أرض|عمار[ةه]|دونم|apartment|villa|house|land plot|real estate/iu],
  ["VEHICLE", /سيار[ةه]|مركب[ةه]|جيب\s|بيك ?اب|موديل 20\d\d|تويوتا|هيونداي|كيا|مرسيدس|نيسان|car\b|vehicle|sedan|suv\b|pickup/iu],
  ["PHONE", /هاتف|جوال|موبايل|آيفون|ايفون|سامسونج جالكسي|جالكسي|iphone|galaxy|smartphone|phone/iu],
  ["FURNITURE", /كنب[ةه]?|أريك[ةه]|اريك[ةه]|طاول[ةه]|كرسي|سرير|خزان[ةه]|أثاث|اثاث|غرف[ةه] نوم|sofa|couch|table|chair|bed\b|wardrobe|furniture/iu],
  ["ELECTRONICS", /لابتوب|حاسوب|كمبيوتر|سماع[ةه]|شاش[ةه]|تلفزيون|بلايستيشن|laptop|computer|headphone|monitor|tv\b|playstation/iu],
];
const CATEGORY: Record<string, DealKind> = { cars: "VEHICLE", property: "REAL_ESTATE", home: "FURNITURE", electronics: "ELECTRONICS" };

function kindOfItem(item: ItemSignals): { kind: DealKind; basis: "CATEGORY" | "WORDS" | "NONE" } {
  const text = ` ${item.title} ${item.category ?? ""} ${item.description ?? ""} `;
  const mapped = item.categoryId ? CATEGORY[item.categoryId] : undefined;
  // A phone filed under electronics is still a phone: words refine the seller's broad category.
  for (const [kind, pattern] of WORDS) if (pattern.test(text) && (!mapped || mapped === kind || (mapped === "ELECTRONICS" && kind === "PHONE"))) return { kind, basis: "WORDS" };
  if (mapped) return { kind: mapped, basis: "CATEGORY" };
  return { kind: "GENERAL", basis: "NONE" };
}

/** The deal's kind: the most consequential item wins (an order with a car is a car deal). */
export function dealKindOf(items: readonly ItemSignals[]): { kind: DealKind; basis: "CATEGORY" | "WORDS" | "NONE" } {
  const rank: DealKind[] = ["REAL_ESTATE", "VEHICLE", "PHONE", "ELECTRONICS", "FURNITURE", "GENERAL"];
  const each = items.map(kindOfItem);
  return each.sort((a, b) => rank.indexOf(a.kind) - rank.indexOf(b.kind))[0] ?? { kind: "GENERAL", basis: "NONE" };
}

/** Instant schemes and wallets that work inside one country's banking system. */
const LOCAL_SCHEMES = new Set(["CLIQ", "INSTAPAY", "SARIE_INSTANT", "AANI", "WAMD", "FAWRAN", "FAWRI_PLUS", "BENEFIT_PAY", "STC_PAY", "KNET", "LOCAL_WALLET"]);
const RECOMMENDABLE = new Set(["VERIFIED_METHOD", "INTEGRATED_PROVIDER"]);

/** Preference order per kind; only methods in the candidate list are ever named. */
const PREFERENCE: Record<DealKind, readonly string[]> = {
  REAL_ESTATE: ["BANK_TRANSFER", "SARIE_INSTANT", "FAWRI_PLUS"],
  VEHICLE: ["BANK_TRANSFER", "SARIE_INSTANT", "FAWRI_PLUS", "LOCAL", "CASH_IN_PERSON"],
  PHONE: ["LOCAL", "CASH_IN_PERSON", "COD", "BANK_TRANSFER"],
  ELECTRONICS: ["LOCAL", "CASH_IN_PERSON", "COD", "BANK_TRANSFER"],
  FURNITURE: ["CASH_IN_PERSON", "COD", "LOCAL", "BANK_TRANSFER"],
  GENERAL: ["LOCAL", "CASH_IN_PERSON", "COD", "BANK_TRANSFER"],
};
const WHY: Record<DealKind, (label: string) => string> = {
  REAL_ESTATE: (l) => `للعقار أقترح ${l} لأنه يترك أثرًا موثقًا لمبلغ كبير`,
  VEHICLE: (l) => `للسيارة أقترح ${l} بدل حمل مبلغ نقدي كبير`,
  PHONE: (l) => `للهاتف أقترح ${l} لأنه سريع ومناسب لقيمة الصفقة`,
  ELECTRONICS: (l) => `لهذا الجهاز أقترح ${l} لأنه سريع ومناسب لقيمة الصفقة`,
  FURNITURE: (l) => `للأثاث أقترح ${l} لتدفع بعد معاينة القطعة عند الاستلام`,
  GENERAL: (l) => `أقترح ${l} لأنه الأبسط بينكما`,
};
const ADVICE: Partial<Record<DealKind, string>> = {
  VEHICLE: "وثّقا الاتفاق، وتحققا من ملكية السيارة وترخيصها وأتمّا نقل الملكية رسميًا قبل التسليم ودفع كامل المبلغ.",
  REAL_ESTATE: "صفقة العقار تحتاج اتفاقًا مكتوبًا وتحققًا من الملكية لدى الجهة الرسمية وإجراءات قانونية؛ لا تدفع قبل التحقق، ويُفضّل الاستعانة بمحامٍ.",
  PHONE: "افحص الهاتف وتأكد أنه غير مقفل بحساب قبل الدفع.",
};

export type RecommendCandidate = { code: string; label: string; kind: string; available: boolean; standing: string };
export type PaymentRecommendation = {
  kind: DealKind;
  kindLabel: string;
  kindBasis: "CATEGORY" | "WORDS" | "NONE";
  orderCountry: string;
  buyerCountry: string | null;
  crossCountry: boolean;
  usable: { code: string; label: string; caveat: string | null }[];
  excluded: { code: string; label: string; reason: string }[];
  suggested: { code: string; label: string } | null;
  advice: string | null;
  text: string;
};

export function recommendPayment(input: {
  items: readonly ItemSignals[];
  accepted: readonly RecommendCandidate[];
  orderCountry: string;
  orderCountryName: string;
  buyerCountry: string | null;
  buyerCountryName: string | null;
}): PaymentRecommendation {
  const { kind, basis } = dealKindOf(input.items);
  const cross = Boolean(input.buyerCountry && input.buyerCountry !== input.orderCountry);
  const usable: PaymentRecommendation["usable"] = [];
  const excluded: PaymentRecommendation["excluded"] = [];
  for (const m of input.accepted) {
    if (!m.available) {
      excluded.push({ code: m.code, label: m.label, reason: "غير متاحة لهذا الطلب" });
      continue;
    }
    if (cross && LOCAL_SCHEMES.has(m.code)) {
      excluded.push({ code: m.code, label: m.label, reason: `نظام محلي في ${input.orderCountryName}؛ لا أفترض أنه متاح لحساب في ${input.buyerCountryName ?? input.buyerCountry}` });
      continue;
    }
    const caveat =
      cross && m.code === "BANK_TRANSFER"
        ? "تحويل دولي: الرسوم وسعر الصرف ومدة الوصول غير معروفة لجاسم؛ اسأل بنكك قبل الاتفاق."
        : cross && (m.code === "CASH_IN_PERSON" || m.code === "COD")
          ? `يتطلب الاستلام داخل ${input.orderCountryName}.`
          : !RECOMMENDABLE.has(m.standing)
            ? "وسيلة يتفق عليها الطرفان؛ لم يتحقق جاسم من توفرها."
            : null;
    usable.push({ code: m.code, label: m.label, caveat });
  }
  const recommendable = usable.filter((m) => RECOMMENDABLE.has(input.accepted.find((a) => a.code === m.code)?.standing ?? ""));
  let suggested: PaymentRecommendation["suggested"] = null;
  for (const want of PREFERENCE[kind]) {
    const hit = recommendable.find((m) => (want === "LOCAL" ? LOCAL_SCHEMES.has(m.code) : m.code === want));
    if (hit) {
      suggested = { code: hit.code, label: hit.label };
      break;
    }
  }
  const advice = ADVICE[kind] ?? null;
  const parts: string[] = [];
  if (!input.accepted.length) parts.push("البائع لم يحدد طرق الدفع بعد؛ يمكنك اقتراح وسيلة وسيُسأل البائع.");
  else if (!usable.length)
    parts.push(
      cross
        ? `لا توجد بين طرق البائع (${input.accepted.map((m) => m.label).join("، ")}) وسيلة أعرف أنك تستطيع استخدامها من ${input.buyerCountryName ?? input.buyerCountry}. يمكنك اقتراح وسيلة تستطيعان استخدامها فعلًا وسيُسأل البائع.`
        : `طرق البائع غير متاحة لهذا الطلب الآن. يمكنك اقتراح وسيلة أخرى وسيُسأل البائع.`,
    );
  else {
    parts.push(`البائع يقبل ${usable.map((m) => m.label).join(" و")}.`);
    if (suggested) parts.push(`${WHY[kind](suggested.label)}${LOCAL_SCHEMES.has(suggested.code) ? "، بشرط أن يكون متاحًا لديك" : ""}.`);
    for (const m of usable) if (m.caveat) parts.push(`${m.label}: ${m.caveat}`);
  }
  if (cross) parts.push(`أنت في ${input.buyerCountryName ?? input.buyerCountry} والصفقة في ${input.orderCountryName}${excluded.some((e) => LOCAL_SCHEMES.has(e.code)) ? `؛ لذلك لم أقترح ${excluded.filter((e) => LOCAL_SCHEMES.has(e.code)).map((e) => e.label).join(" و")}` : ""}.`);
  if (advice) parts.push(advice);
  parts.push("الاختيار لكما، والدفع مباشر بينك وبين البائع؛ جاسم لا يستلم الأموال ولا يضمن التحويل.");
  return {
    kind,
    kindLabel: DEAL_KIND_LABELS_AR[kind],
    kindBasis: basis,
    orderCountry: input.orderCountry,
    buyerCountry: input.buyerCountry,
    crossCountry: cross,
    usable,
    excluded,
    suggested,
    advice,
    text: parts.join(" "),
  };
}
