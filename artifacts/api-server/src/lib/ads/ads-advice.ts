/**
 * Jassim Ads — what Jassim says about his own ad catalog, in the conversation.
 *
 * This module holds the words, not the prices: every amount it prints comes from the catalog rows
 * the server read, and every benefit it names is a benefit the shipped surfaces actually give. A
 * placement with no serving surface says so plainly instead of being described as available.
 *
 * Rules it keeps:
 *  - it never promises views, clicks or sales, and it says so when asked;
 *  - it never calls one option the best; it names the difference and leaves the choice to the seller;
 *  - it never invents a comparison with real performance it does not have.
 *
 * Pure and deterministic: no database, no clock, no model.
 */
import { daysLabel } from "../promotion-campaigns";
import { AD_PLACEMENT_LABELS, placementIsServed, type AdPlacement } from "./catalog-cells.ts";
import type { CatalogRow } from "./conversational-campaign.ts";

export type AdviceInput = {
  rows: readonly CatalogRow[];
  minorUnitScale: number;
  currencyCode: string;
};

export type AdviceAnswer = { kind: string; text: string };

/** The benefit of each placement, in the seller's words. No promise, no ranking. */
export const PLACEMENT_BENEFIT: Record<AdPlacement, string> = {
  HERO: "مساحة بارزة أعلى واجهة المحادثة، تُعرض لمن هم في سوقك، ولا تُعرض لك إعلاناتك أنت.",
  SIDEBAR: "بطاقة في الموضع الجانبي، ويمكن أن ترتبط بفئة ما يطّلع عليه المشاهد في محادثته.",
  TOP_BAR: "شريط مخصص للمنتجات المروّجة فوق حقل المحادثة.",
  FEATURED: "تعزيز ظهور منتج واحد ضمن نتائج البحث المميزة.",
  PRODUCT_BOOST: "تعزيز ظهور منتج محدد في المواضع المؤهلة.",
  STORE_BOOST: "زيادة ظهور المتجر في المواضع التي تدعم المتاجر.",
  FEATURED_STORE: "إبراز المتجر كمتجر مميز في موضعه المخصص.",
  CATEGORY_SPONSORSHIP: "رعاية فئة معينة في موضع الرعاية، مع وضوح أن المحتوى إعلاني.",
  SEASONAL: "حملة مرتبطة بمناسبة أو موسم، مع ربطها بمنتجاتك أو متجرك.",
  SPONSORED_SEARCH: "ظهور ضمن نتائج البحث ذات الصلة، ويُحتسب فقط النقر المؤهل.",
  SPONSORED_RECOMMENDATION: "بطاقة مرتبطة بسياق المشاهد واهتمامه، باحتساب النقر المؤهل فقط.",
  DEMAND: "مطابقة منتجك مع طلبات مشترين ذات صلة، بلا كشف هوية أو محادثات، وبلا ضمان بيع.",
};

const money = (minor: number, scale: number) => (minor / 10 ** scale).toLocaleString("en-US", { maximumFractionDigits: 2 });

/** The approved durations and amounts for one placement, as the catalog holds them. */
export function placementPrices(placement: string, input: AdviceInput) {
  return input.rows
    .filter((row) => row.placement === placement)
    .map((row) => ({
      days: row.pricingUnit === "PERIOD" ? row.durationDays : null,
      priceMinor: row.priceMinor,
      perDay: row.pricingUnit === "DAY",
      unitChargeMinor: null as number | null,
      label: row.pricingUnit === "PERIOD" ? `${row.durationDays} يومًا: ${money(row.priceMinor, input.minorUnitScale)} ${row.currencyCode}` : `${money(row.priceMinor, input.minorUnitScale)} ${row.currencyCode} لكل يوم`,
      available: row.available,
    }))
    .sort((a, b) => (a.days ?? 0) - (b.days ?? 0));
}

/**
 * The «خيارات الترويج المتاحة» card. It lists every placement the catalog prices, in the catalog's
 * own amounts, and marks the ones that cannot be sold yet.
 */
export function optionsCard(input: AdviceInput) {
  const items = (Object.keys(AD_PLACEMENT_LABELS) as AdPlacement[])
    .filter((placement) => input.rows.some((row) => row.placement === placement))
    .map((placement) => {
      const prices = placementPrices(placement, input);
      const served = placementIsServed(placement);
      return {
        id: placement,
        label: AD_PLACEMENT_LABELS[placement],
        benefit: PLACEMENT_BENEFIT[placement],
        prices: prices.map((price) => price.label),
        forSale: served && prices.some((price) => price.available),
        note: served
          ? prices.some((price) => price.available)
            ? null
            : "السعر معتمد، لكن هذا الموضع غير مفتوح للبيع الآن."
          : "السعر معتمد للتصميم، والموضع غير مهيأ للعرض بعد؛ لا يُباع حتى يكتمل.",
      };
    });
  return {
    kind: "ADS_OPTIONS" as const,
    title: "خيارات الترويج المتاحة",
    note: "الأسعار من كتالوج السوق المعتمد. السعر لا يضمن مشاهدات أو نقرات أو مبيعات.",
    items,
  };
}

const norm = (text: string) =>
  text
    .replace(/[\u064B-\u0652\u0670]/g, "")
    .replace(/[إأآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/[ىي]/g, "ي")
    .replace(/[؟?!،,؛;:.()«»"'\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

const PLACEMENT_WORDS: [RegExp, AdPlacement][] = [
  [/\bhero\b|(?:ال)?اعلان (?:ال)?رئيسي|(?:ال)?رئيسي/u, "HERO"],
  [/sidebar|(?:ال)?شريط (?:ال)?جانبي|(?:ال)?جانبي/u, "SIDEBAR"],
  [/top\s*bar|(?:شريط|شريطه) (?:ال)?منتجات|(?:ال)?منتجات (?:ال)?مروجه/u, "TOP_BAR"],
  // The product names «ترويج منتج» / «ترويج متجر» only: the possessive «ترويج منتجي» / «ترويج متجري»
  // is the seller's general request for their own listing or store plan, not a named placement.
  [/product boost|ترويج منتج(?![يى])/u, "PRODUCT_BOOST"],
  [/store boost|ترويج متجر(?![يى])|تعزيز (?:ال)?متجر/u, "STORE_BOOST"],
  [/featured store|متجر (?:ال)?مميز/u, "FEATURED_STORE"],
  [/category sponsorship|رعايه فئه|رعايه (?:ال)?فئه/u, "CATEGORY_SPONSORSHIP"],
  [/seasonal|موسمي|موسميه/u, "SEASONAL"],
  [/sponsored search|اعلان (?:في )?(?:ال)?بحث|(?:ال)?بحث (?:ال)?مدفوع/u, "SPONSORED_SEARCH"],
  [/contextual|سياقي|سياقيه/u, "SPONSORED_RECOMMENDATION"],
  [/go sell|روح بيع لي|بيع لي/u, "DEMAND"],
  [/featured|(?:ال)?منتجات (?:ال)?مميزه|(?:ال)?مميزه/u, "FEATURED"],
];

export function placementNamed(message: string): AdPlacement | null {
  const text = norm(message);
  return PLACEMENT_WORDS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

function placementsNamed(message: string): AdPlacement[] {
  const text = norm(message);
  const found = PLACEMENT_WORDS.filter(([pattern]) => pattern.test(text)).map(([, placement]) => placement);
  return [...new Set(found)];
}

const BENEFIT_QUESTION = /(?:شو|ما|ايش|وش) (?:فايده|فائده|فائدته|ميزته|مميزاته)|ليش (?:اختار|استخدم)|لماذا (?:اختار|استخدم)|شو (?:يعمل|يسوي)|كيف (?:يعمل|يشتغل)/u;
const DIFFERENCE_QUESTION = /(?:ال)?فرق|(?:ال)?فرق بين|قارن|مقارنه|(?:اي) (?:افضل|احسن|انسب)|(?:وش|شو) (?:الفرق|افضل)/u;
const PRICE_MODE_QUESTION = /(?:مقابل|بنظام) (?:ال)?نقره|(?:ال)?دفع (?:لكل|على) (?:ال)?نقره|(?:ال)?دفع (?:ب)?(?:ال)?مده|cpc|مده ثابته|ثابت/u;
const DURATION_QUESTION = /(?:اذا|لو) (?:اخترت|اختر) (\d{1,2}) (?:يوم|ايام)|(?:ال)?مده (?:ال)?اقل|كم (?:يوم|مده)/u;
const BUDGET_QUESTION = /(?:ال)?حد (?:ال)?ادني|(?:ال)?ميزانيه (?:ال)?يوميه|كم (?:ال)?ميزانيه/u;
const STOP_QUESTION = /(?:اوقف|ايقاف|الغاء|الغى|اوقفها|ايقافها)|(?:هل|اقدر|استطيع) (?:اوقف|الغي)/u;
const GUARANTEE_QUESTION = /(?:يضمن|تضمن|ضمان)/u;
const MULTIPLE_QUESTION = /اكثر من (?:نوع|اعلان|حمله)|(?:اكثر|عدة) (?:من )?(?:ال)?انواع|(?:نوعين|نوعان)/u;
/** A word that makes a question about advertising (the catalog, a placement, a campaign). */
const ADS_WORD = /اعلان|ترويج|روج|حمل|ممول|موضع|بانر|بنر|شريط|جانبي|رئيسي|نقره|بوست|اسوق|تسويق|cpc|boost|banner/u;
const OPTIONS_REQUEST = /(?:شو|ما|ايش|وش) (?:ال)?(?:خيارات|انواع|طرق) (?:ال)?ترويج|(?:ال)?خيارات (?:ال)?متاحه|(?:كيف|بشو) (?:اروج|اروّج|اسوق)|(?:شو|ما) (?:ال)?متاح/u;

/** Whether this sentence asks about the catalog rather than starting a campaign. */
export function adviceIntent(message: string): "OPTIONS" | "EXPLAIN" | "COMPARE" | null {
  const text = norm(message);
  if (OPTIONS_REQUEST.test(text)) return "OPTIONS";
  // «قارن الأول والثاني», «كم يوم؟» or «أي أفضل؟» from a buyer are about listings, not the ads
  // catalog: a catalog question names advertising.
  if (!ADS_WORD.test(text)) return null;
  if (DIFFERENCE_QUESTION.test(text)) return "COMPARE";
  if (
    BENEFIT_QUESTION.test(text) ||
    PRICE_MODE_QUESTION.test(text) ||
    DURATION_QUESTION.test(text) ||
    BUDGET_QUESTION.test(text) ||
    STOP_QUESTION.test(text) ||
    GUARANTEE_QUESTION.test(text) ||
    MULTIPLE_QUESTION.test(text)
  )
    return "EXPLAIN";
  return null;
}

/** The shortest honest comparison of two placements: what each does, and what each costs. */
export function comparePlacements(a: AdPlacement, b: AdPlacement, input: AdviceInput): string {
  const line = (placement: AdPlacement) => {
    const prices = placementPrices(placement, input);
    const sold = placementIsServed(placement);
    const priceText = prices.length ? prices.map((price) => price.label).join("، ") : "لا يوجد سعر معتمد لهذا الموضع في سوقك";
    const status = sold ? "" : " (غير معروض للبيع بعد)";
    return `• ${AD_PLACEMENT_LABELS[placement]}${status}: ${PLACEMENT_BENEFIT[placement]} السعر: ${priceText}.`;
  };
  return [
    `الفرق بين ${AD_PLACEMENT_LABELS[a]} و${AD_PLACEMENT_LABELS[b]}:`,
    line(a),
    line(b),
    "ليس أحدهما أفضل دائمًا: الموضع يحدد أين يظهر إعلانك، والسعر يحدد التكلفة. اختر حسب هدفك، ولا يوجد ضمان مبيعات.",
  ].join("\n");
}

/**
 * One answer to one seller question, from the catalog and the shipped rules. Returns null when the
 * sentence is not a catalog question, so the rest of the conversation keeps its routing.
 */
export function answerCatalogQuestion(message: string, input: AdviceInput): AdviceAnswer | null {
  const text = norm(message);
  const named = placementsNamed(message);

  if (DIFFERENCE_QUESTION.test(text) && named.length >= 2) return { kind: "COMPARE", text: comparePlacements(named[0]!, named[1]!, input) };

  if (BUDGET_QUESTION.test(text)) {
    const search = placementPrices("SPONSORED_SEARCH", input);
    const contextual = placementPrices("SPONSORED_RECOMMENDATION", input);
    return {
      kind: "DAILY_BUDGET",
      text: [
        "الميزانية اليومية تخص الإعلانات المحسوبة بالنقرة فقط:",
        `• إعلان في البحث: ${search[0]?.label ?? "غير معتمد"} هي ميزانية يوم ابتدائي.`,
        `• البطاقة السياقية: ${contextual[0]?.label ?? "غير معتمد"} هي ميزانية يوم ابتدائي.`,
        "الإعلانات المحسوبة بالمدة لا تحتاج ميزانية يومية: تدفع مبلغًا واحدًا للمدة المختارة.",
      ].join("\n"),
    };
  }

  if (GUARANTEE_QUESTION.test(text))
    return {
      kind: "NO_GUARANTEE",
      text: "لا. السعر يشتري الظهور في الموضع والمدة، ولا يضمن مشاهدات أو نقرات أو مبيعات. لا أعرض عليك رقمًا متوقعًا لأنه لن يكون صحيحًا.",
    };

  if (STOP_QUESTION.test(text))
    return {
      kind: "CAN_STOP",
      text: "نعم. تستطيع إيقاف حملتك من المحادثة: قل «أوقف الحملة» ثم أكّد، وأوقفها على الخادم. الإيقاف ينهي الظهور، ولا يعيد المبلغ المدفوع مقابل مدة استُخدمت.",
    };

  if (MULTIPLE_QUESTION.test(text))
    return {
      kind: "MULTIPLE",
      text: "نعم، يمكنك تشغيل أكثر من نوع إعلان في الوقت نفسه. القيد الوحيد: حملة واحدة قائمة أو دفع قيد الإتمام على الموضع نفسه. الأنواع نفسها مصدرها الكتالوج المعتمد.",
    };

  if (PRICE_MODE_QUESTION.test(text))
    return {
      kind: "PRICING_MODE",
      text: [
        "طريقتان للدفع في الكتالوج:",
        "• مقابل مدة ثابتة: مبلغ واحد لعدد أيام محدد (3 أو 7 أو 10 أو 14 أو 20 أو 30). يظهر إعلانك في الموضع طوال المدة.",
        "• مقابل النقرة المؤهلة: تدفع عن كل نقرة مؤهلة فقط، بسقف ميزانية يومية. النقرات المكررة أو غير المؤهلة لا تُحتسب.",
      ].join("\n"),
    };

  const durationMatch = text.match(DURATION_QUESTION);
  const durationPlacement = named[0] ?? ("HERO" as AdPlacement);
  if (durationMatch && /\d/.test(text)) {
    const days = Number(durationMatch[1]);
    const prices = placementPrices(durationPlacement, input);
    const chosen = prices.find((price) => price.days === days);
    if (chosen)
      return {
        kind: "DURATION",
        text: `لمدة ${daysLabel(days)} في ${AD_PLACEMENT_LABELS[durationPlacement]}: ${chosen.label}. يمكنك تغيير المدة لاحقًا قبل الاعتماد، وسيُعاد حساب السعر من الكتالوج.`,
      };
    return {
      kind: "DURATION",
      text: `${AD_PLACEMENT_LABELS[durationPlacement]} لا يُباع لهذه المدة. المدد المعتمدة: ${prices.map((price) => price.days).filter((day): day is number => day !== null).join("، ")} يومًا.`,
    };
  }

  if (BENEFIT_QUESTION.test(text) && named.length === 1) {
    const placement = named[0]!;
    const prices = placementPrices(placement, input);
    const sold = placementIsServed(placement);
    return {
      kind: "BENEFIT",
      text: [
        `${AD_PLACEMENT_LABELS[placement]}: ${PLACEMENT_BENEFIT[placement]}`,
        prices.length ? `الأسعار المعتمدة: ${prices.map((price) => price.label).join("، ")}.` : "لا يوجد سعر معتمد لهذا الموضع في سوقك الآن.",
        sold ? "" : "هذا الموضع مسعّر للتصميم لكنه غير معروض للبيع بعد، فلا أبيعك ما لا أستطيع عرضه.",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }

  if (placedNamesOnly(named) && /(?:مناسب|يناسب|يفيد|هل)/u.test(text)) {
    const placement = named[0]!;
    return {
      kind: "FIT",
      text: `${AD_PLACEMENT_LABELS[placement]}: ${PLACEMENT_BENEFIT[placement]} يناسبك إذا كان هدفك هذا الموضع بعينه. لا أستطيع أن أقول إنه سيجلب مبيعات؛ لا أملك نتائج مضمونة. أقدر أن أقارن لك خيارين بالأسعار.`,
    };
  }

  return null;
}

const placedNamesOnly = (named: AdPlacement[]) => named.length === 1;
