/**
 * What a visitor asks that belongs to an account, read in code before the product search (guest test
 * on production, 2027-01-01): a delivery, a job, selling. Each gets the sign-up card with one honest
 * line, never «لا يوجد … معروض». The plans and their prices are public, so a visitor reads them first.
 * No model call.
 */
import { bulkIntentOf } from "../ai/bulk-compare-turn";
import { connectStatusAsk } from "../ai/connect-status-turn";
import { deliveryIntentOf } from "../ai/delivery-control-turn";
import { orderStepRequest } from "../ai/order-control-turn";
import { executeSupplierStartTurn, journeyCommand, journeyWordsOn, platformFactTurn } from "../ai/journey-words";
import { normalizeControlText } from "../ai/product-control-turn";
import { asksForTemplate } from "../ai/sheet-template-turn";
import { spokenCommand } from "../ai/spoken-commands";
import { accountSettingAsk } from "../ai/settings-control-turn";
import { shopWordsOf, shopWordsOn } from "../ai/shop-words-turn";
import { supplyListOf } from "../ai/supply-order-turn";
import { bulkCompareOn } from "./bulk-compare";
import { businessPlans } from "./business";
import { getCommercialPolicy } from "./commercial-policy";
import { formatReferencePrice, PLAN_CODES } from "./subscription-plans";
import { combinedOrderOn } from "./supply-order";

type Market = Parameters<typeof businessPlans>[0];

const WISH = String.raw`(?:ابي|ابغي|ابغى|بدي|اريد|احتاج|محتاج|ودي|حاب|ممكن|بسرعه|لو سمحت)`;

/** «أبي توصيل غرض من عمان للزرقاء», «بدي مندوب يوصل طلب», «أحتاج سائق يوصل لي». Not «سيارة توصيل للبيع». */
const DELIVERY = new RegExp(
  String.raw`^(?:(?:جاسم|يا جاسم)\s+)?(?:${WISH}\s+)?(?:(?:ان\s+)?(?:اطلب|طلب)\s+)?(?:توصيل|مندوب|مندوب توصيل|سائق توصيل|سائق يوصل|كابتن|مشوار|حد يوصل|احد يوصل|شخص يوصل)(?:\s|$)|^(?:${WISH}\s+)?(?:وصل|وصلي|وصلولي|وصل لي|اوصل|توصل)\s+(?:لي\s+)?(?:غرض|طلب|طرد|شحنه|اغراض|اكل|هديه|ورق|اوراق|مفتاح)`,
  "u",
);
const FOR_SALE = /(?:للبيع|بيع|اشتري|شراء|سعر|بكم)/u;

export function guestDeliveryAsk(normalized: string): boolean {
  return DELIVERY.test(normalized) && !FOR_SALE.test(normalized);
}

/** «أبحث عن وظيفة محاسب», «بدي شغل», «وظفني», «نحتاج موظف مبيعات». */
const JOB = new RegExp(
  String.raw`(?:^|\s)(?:ابحث عن|${WISH}|دور لي|دورلي|يوجد|عندكم)\s+(?:(?:ال)?وظيف[هة]|(?:ال)?وظايف|(?:ال)?وظائف|شغل|دوام)(?:\s|$)|^(?:(?:ال)?وظيف[هة]|(?:ال)?وظايف|(?:ال)?وظائف)\s+\S+|(?:^|\s)(?:وظفني|وظفوني|اتوظف)(?:\s|$)|(?:^|\s)(?:${WISH}|نحتاج|مطلوب|ابحث عن|نبحث عن)\s+(?:موظف|موظفه|موظفين|مرشحين)(?:\s|$)`,
  "u",
);

export function guestJobAsk(normalized: string): boolean {
  return JOB.test(normalized) && !/(?:كيف|ليش|لماذا|شو رايك|نصيح[هة])/u.test(normalized);
}

/** «أريد أعمل إعلان لمنتجي», «بدي أروج لمنتجاتي»: their own product to advertise, never a product's name to search for. */
const ADVERTISE = new RegExp(
  String.raw`^(?:(?:جاسم|يا جاسم)\s+)?(?:${WISH}\s+)?(?:ان\s+)?(?:(?:اعمل|اسوي|انشئ|احط|انزل|اضيف|عمل|انشاء)\s+(?:لي\s+)?(?:اعلان|اعلانا|اعلانات|ترويج|حمل[هة])(?:\s+(?:ممول|ممولا|اعلاني[هة]))?\s+(?:ل|عن|على|علي)\s*|(?:اعلن|اروج)\s+(?:ل|عن|على|علي)?\s*)(?:منتج|منتجات|بضاع|محل|متجر|مشروع|خدم|نشاط|شرك)\p{L}*$`,
  "u",
);

export function guestAdvertiseAsk(normalized: string): boolean {
  return ADVERTISE.test(normalized.replace(/[؟?!.،]/gu, "").trim());
}

/** «شو الباقات والأسعار عندكم؟», «كم سعر الاشتراك», «ما هي خطط جاسم». */
const PLANS = /(?:^|\s)(?:ال)?(?:باقات|باق[هة]|خطط|اشتراكات|اشتراك)(?:\s|$)/u;
const ASKING = /(?:^|\s)(?:شو|وش|ايش|ما|ماهي|كم|بكم|قديش|اعرض|وريني|اسعار|سعر|الاسعار|عندكم|الفرق|تكلف[هة])(?:\s|$)|[؟?]/u;

export function guestPlansAsk(normalized: string): boolean {
  return PLANS.test(normalized) && ASKING.test(normalized);
}

/** Delivery steps whose own words name the delivery or its fare; «حاول مرة ثانية» is ordinary talk from a visitor. */
const DELIVERY_STEPS = new Set(["FARE_YES", "FARE_NO", "OWN_START", "CANCEL", "DRIVER_ACCEPT", "DRIVER_DECLINE"]);

/** «اقبل الطلب», «أوقف إشعارات الطلبات», «شخّص ربط متجري»: an account's own order, setting or store, never a question for the model. */
export function guestAccountAsk(message: string): boolean {
  // The same reading a signed-in person's sentence gets in product-control-turn.
  const text = normalizeControlText(message).replace(/^(?:جاسم|يا\s+جاسم)\s+/u, "").trim();
  return Boolean(orderStepRequest(text)) || DELIVERY_STEPS.has(deliveryIntentOf(text)?.kind ?? "") || accountSettingAsk(text) || connectStatusAsk(text);
}

/** «قارن أسعار الجملة لـ 20 كرتونة ماء», «طلبية للمحل: …»: real suppliers' own prices. A model asked instead made an estimate up. */
export function guestWholesaleAsk(message: string): boolean {
  return (bulkCompareOn() && bulkIntentOf(message) !== null) || (combinedOrderOn() && supplyListOf(message) !== null) ||
    (shopWordsOn() && ["ONE", "LIST_WITHOUT_COUNTS", "USUAL", "LAST_WEEK"].includes(shopWordsOf(message)?.kind ?? ""));
}

/**
 * DINAR_JOURNEY_WORDS for a visitor: the platform's own facts as they are, and for an everyday sentence that
 * means a command («عندي شركة توصيل», «بكم الإعلان الجانبي؟», «سجلني سائق») the line for the account it needs.
 */
export function guestJourneyAnswer(message: string): { body: string; requiresAuth: boolean } | null {
  if (!journeyWordsOn()) return null;
  const fact = platformFactTurn(message)?.result as { control?: { title: string; lines: string[] } } | undefined;
  if (fact?.control) return { body: [fact.control.title, ...fact.control.lines].join("\n"), requiresAuth: false };
  const account = (body: string) => ({ body, requiresAuth: true });
  if (executeSupplierStartTurn(message) || asksForTemplate(normalizeControlText(message)) || /^(?:اعطني|اعطيني|بدي|هات)\s+قالب\s+(?:excel|اكسل|اكسيل)$/iu.test(normalizeControlText(message))) return account(GUEST_SUPPLIER_NOTE);
  const command = spokenCommand(journeyCommand(message));
  if (/سائق|شركه? ?توصيل|شركة توصيل|متاح$|^مناطق عملي/u.test(command) && /^(?:سجل|سجّل|حال|انا|مناطق|اريد)/u.test(command)) return account(GUEST_DRIVER_NOTE);
  if (command === message || /^ابحث عن/u.test(command)) return null;
  if (/^قالب/u.test(command)) return account(GUEST_SUPPLIER_NOTE);
  if (/علان|^روج|^انشئ حمله/u.test(command)) return account(GUEST_ADVERTISE_NOTE);
  if (/وظيف/u.test(command)) return account(GUEST_JOB_NOTE);
  return account(GUEST_ACCOUNT_NOTE);
}

/** The free plan and each plan open in this market, with the market's own approved price. */
export async function guestPlansText(market: Market): Promise<string> {
  const [commercial, catalog] = await Promise.all([
    getCommercialPolicy(market.id),
    businessPlans(market).catch((): Awaited<ReturnType<typeof businessPlans>> => []),
  ]);
  const lines = PLAN_CODES.filter((code) => code !== "DINAR_BUSINESS").flatMap((code) => {
    const plan = commercial.subscriptionPlans.plans[code];
    if (!plan || plan.status === "RETIRED" || !plan.availableInMarket) return [];
    const product = catalog.find((item) => item.planCode === code);
    const price = product ? `${product.priceLabel} لكل ${product.durationDays} يومًا` : `${formatReferencePrice(plan.referencePrice)} شهريًا`;
    return [`- ${plan.nameAr}: ${price}.`];
  });
  return [
    "باقات جاسم:",
    "- المجانية: تبدأ بها دون دفع.",
    ...lines,
    "كل الباقات فيها قدرات جاسم نفسها، والفرق في سعة الاستخدام. للاشتراك أنشئ حسابك المجاني من البطاقة أدناه، ثم قل «أريد أن أشترك».",
  ].join("\n");
}

export const GUEST_DELIVERY_NOTE = "التوصيل يُطلب باسمك ويصل إلى سائق حقيقي، لذلك يحتاج حسابًا. أنشئ حسابك المجاني من البطاقة أدناه، ثم اكتب طلبك مرة أخرى وأجهّزه لك. لم يُرسل شيء.";
export const GUEST_JOB_NOTE = "البحث عن وظيفة أو عن موظفين يُحفظ في حسابك، لذلك يحتاج حسابًا. أنشئ حسابك المجاني من البطاقة أدناه، ثم اكتب طلبك مرة أخرى وأعرض لك المطابق.";
export const GUEST_ADVERTISE_NOTE = "الإعلان الممول يُنشأ من حسابك لمنتج نشرته أنت. أنشئ حسابك المجاني من البطاقة أدناه، ثم انشر منتجك وقل «أريد إعلانًا لمنتجي»؛ أعرض لك الأنواع وأسعارها قبل أي دفع.";
export const GUEST_SELL_NOTE = "البيع في جاسم يحتاج حسابًا، حتى يُحفظ إعلانك باسمك ويصلك المشترون. أنشئ حسابك المجاني من البطاقة أدناه، وبعد الدخول أكمل معك الإعلان نفسه من حيث توقفنا.";
export const GUEST_ACCOUNT_NOTE = "هذا يخص حسابك: طلباتك أو إعداداتك أو متجرك، لذلك يحتاج تسجيل الدخول. أنشئ حسابك المجاني أو سجّل دخولك من البطاقة أدناه، ثم اكتب طلبك مرة أخرى. لم يتغير شيء.";
export const GUEST_DRIVER_NOTE = "أهلًا بك في التوصيل مع جاسم. التسجيل يُحفظ في حسابك: أنشئ حسابك المجاني من البطاقة أدناه، ثم اكتب الجملة نفسها وأكمل معك خطوة بخطوة. لم يُسجَّل شيء بعد.";
export const GUEST_SUPPLIER_NOTE = "أهلًا بك موردًا في جاسم. أنشئ حسابك المجاني من البطاقة أدناه، ثم قل «أنا مورد»: تسجّل نشاطك، أو ترسل قائمة منتجاتك وأسعارك، أو تربط متجرك. لا عمولة، والمحل يدفع لك مباشرة.";
export const GUEST_WHOLESALE_NOTE = "أسعار الجملة وطلبيات المحلات تأتي من الموردين أنفسهم، لذلك تحتاج حسابًا. أنشئ حسابك المجاني من البطاقة أدناه، ثم أرسل قائمتك مرة أخرى. لا أعطيك أسعارًا تقديرية.";
