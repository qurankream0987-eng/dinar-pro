import { connectStoreLinkEnabled } from "../connect/partners";
import { contextText } from "./context-intent";

/**
 * One sentence, said the way people say it, read as the command Jassim already answers. The stored
 * message is unchanged; a rule claims the whole sentence, so a longer request keeps its own route.
 * No model is consulted and no command here acts by itself: each keeps its own review and permission.
 */
const WANT = "(?:(?:انا\\s+)?(?:بدي|اريد|ابي|ابغي|ابغى|حاب|حابب|ودي|ممكن|لو سمحت)\\s+(?:ان\\s+)?)?";
const PLATFORM = "(?:شوبيفاي|شوبفاي|shopify|سله|salla|زد|zid|ووكومرس|woocommerce)";
const CONNECT = "(?:(?:جاسم\\s+)?(?:كونيكت|كونكت|connect)|جاسم)";
const rule = (pattern: string, command: string | ((match: RegExpExecArray) => string)) => ({ pattern: new RegExp(`^${pattern}$`, "iu"), command });

const COMMANDS = [
  // «وين الطلبات اللي عندي؟», «شو الطلبات اللي وصلتني؟», «الطلبات الواردة»
  rule("(?:(?:وين|اين|فين|شو|وش|ايش|كم|اعرض|ورني|وريني|فرجيني|شوف|افتح)\\s+(?:لي\\s+)?)?(?:ال)?طلبات\\s+(?:(?:اللي|الي|التي)\\s+)?(?:عندي|وصلتني|وصلوني|اجتني|جتني|جاتني|علي|الوارده|الجديده|الي)", "طلباتي"),
  rule("(?:في|فيه|هل\\s+(?:في|عندي)|عندي)\\s+(?:اي\\s+)?طلبات(?:\\s+(?:جديده|عندي|لي))?", "طلباتي"),
  // «بدي أسجل سائق توصيل عند جاسم»
  rule(`${WANT}(?:اسجل|سجلني|تسجيل|اشترك|انضم|اشتغل|اصير)\\s+(?:حالي\\s+|نفسي\\s+)?(?:ك\\s*)?(?:سائق|سواق|سايق|مندوب|كابتن)(?:\\s+توصيل)?(?:\\s+(?:عند|مع|في|ب)\\s*(?:جاسم|عندكم|معكم|كم))?`, "سجلني سائق توصيل"),
  rule("(?:فعلني|خليني|حطني|سجلني|اجعلني)\\s+متاح(?:\\s+(?:للتوصيل|الان|هلا|هلق|الحين))?", "انا متاح"),
  rule("(?:خليني|حطني|سجلني|اجعلني)\\s+(?:غير|مو|مش)\\s+متاح(?:\\s+(?:الان|هلا|هلق|الحين))?", "انا غير متاح"),
  // «ألغي التجديد التلقائي لاشتراكي», «بدي أوقف الاشتراك»
  rule(`${WANT}(?:الغ|الغي|الغاء|اوقف|وقف|ايقاف|وقفلي|الغيلي)\\s+(?:لي\\s+)?(?:(?:ال)?تجديد(?:\\s+(?:ال)?تلقائي)?\\s*(?:(?:ل|لل|تبع|في|من)?\\s*(?:ال)?اشتراك(?:ي)?)?|(?:ال)?اشتراك(?:ي)?(?:\\s+(?:ال)?(?:تلقائي|شهري))?)`, "الغاء اشتراكي"),
  // «أسعار الإعلانات», «شو أنواع الإعلانات وأسعارها؟»
  rule("(?:(?:كم|شو|وش|ايش|ما|اعرض|ورني|وريني)\\s+(?:هي\\s+)?)?(?:(?:ال)?(?:اسعار|سعر|انواع|باقات|تكلفه)\\s+(?:و\\s*(?:اسعار|انواع)\\s+)?(?:ال)?(?:اعلانات|اعلان الممول|اعلانات الممولة|اعلانات الممولة|ترويج والاعلانات))(?:\\s+و(?:اسعارها|انواعها))?(?:\\s+(?:عندكم|في جاسم|ب?جاسم))?", "اسعار الترويج"),
  // «بدي أعمل ترويج للطاولة»
  rule(`${WANT}(?:اعمل|اسوي|سوي|عمل|اعملي|سويلي)\\s+(?:لي\\s+)?(?:ترويج|دعايه|اعلان ممول)\\s+(?:(لل)|(?:ل|علي|عن)\\s*)?(.{2,60})`, (match) => `روج ${match[1] ? "ال" : ""}${match[2]!.trim()}`),
  // «بدي جاسم الطائر لمنتجي»: a merchant asking for a campaign, not for somebody's round.
  rule(`${WANT}(?:حمله\\s+)?جاسم\\s+(?:ال)?طا[يئ]ر\\s+(?:ل|علي\\s+)(?:منتجي|منتجاتي|اعلاني|بضاعتي|متجري|محلي)`, "انشئ حمله جاسم الطائر لمنتجي"),
];

/** Answered by the store-link card; without it (DINAR_CONNECT_STORE_LINK) the words keep their earlier route. */
const CONNECT_COMMANDS = [
  // «عندي شركة توصيل وبدي أسجلها في كونيكت», «متجري على شوبيفاي», «بدي أربط متجري»
  rule(`(?:عندي|لدي|معي)\\s+(?:شركه|مكتب)\\s+(?:ال)?توصيل\\s+و\\s*${WANT}(?:اسجلها|اربطها|اضيفها|اشركها|اسجله|اربطه)(?:\\s+(?:في|مع|ب|عند|علي)?\\s*${CONNECT})?`, "اريد ربط شركه التوصيل مع جاسم كونيكت"),
  rule(`(?:عندي|لدي|معي)\\s+(?:محل|متجر|شركه|مطعم|صالون|عياده|موقع|نشاط|مكتب)(?:\\s+(?!و)\\S+){0,3}\\s+و\\s*${WANT}(?:اسجلها|اربطها|اضيفها|اسجله|اربطه|اضيفه)\\s+(?:في|مع|ب|عند|علي)?\\s*${CONNECT}`, "اربط متجري مع جاسم كونيكت"),
  rule(`(?:متجري|موقعي|محلي|عندي متجر|لدي متجر)\\s+(?:علي|في|ب)\\s*${PLATFORM}(?:\\s+و\\s*${WANT}اربطه(?:\\s+.{0,20})?)?`, "اربط متجري مع جاسم كونيكت"),
  rule(`${WANT}(?:اربط|ربط|اوصل)\\s+(?:لي\\s+)?(?:متجري|موقعي|محلي|نشاطي|شركتي)(?:\\s+(?:علي\\s+|في\\s+)?${PLATFORM})?(?:\\s+(?:مع|ب|في)\\s*${CONNECT})?`, "اربط متجري مع جاسم كونيكت"),
];

/** Words that praise or hurry and match no listing: «منيحة», «هسا». «رخيصة» keeps its meaning (cheapest first). */
const FILLER = /(?<=\s)(?:و\s*)?(?:منيح|منيحه|كويس|كويسه|حلو|حلوه|زين|زينه|مليح|مليحه|مرتب|مرتبه|هسا|هسه|هلا|هلق|الحين|ضروري|بسرعه|عالسريع|لو سمحت|من فضلك)(?=\s|$)/gu;
const BUYER_WANT = /^(?:(?:انا\s+)?(?:بدي|اريد|ابي|ابغي|ابغى|حاب|حابب|ودي|محتاج|محتاجه|بدور علي|ادور علي|عندكم|في عندكم)\s+)(?!(?:ابيع|اعرض|انشر|اروج|اعمل|اسجل|اربط|اعرف|افهم|اسال|احكي|حدا|احد|اشترك|الغي|اوقف|اوصل|ارجع|اغير|اعدل|بيع|نشر|ان)\S{0,4}(?:\s|$))/u;
/** «شو في عروض حلوة على العطور؟», «في عروض على الجوالات؟» */
const OFFERS_ON = /^(?:(?:شو|وش|ايش|هل)\s+)?(?:(?:في|فيه|عندكم|عندك)\s+)(?:(?:اي|شي)\s+)?(?:عروض|عرض|خصومات|تنزيلات)\s+(?:(?:حلوه|منيحه|زينه|قويه|جديده|اليوم)\s+)?(?:علي|عال|لل|عن)\s*(.{2,40})$/u;

/** Asked as a shelf, listed as one piece: «العطور» → «عطر». */
const BROKEN_PLURAL: Record<string, string> = { عطور: "عطر", كراسي: "كرسي", فساتين: "فستان", احذيه: "حذاء", كتب: "كتاب", قمصان: "قميص", هواتف: "هاتف", مكاتب: "مكتب" };

/** «بدور على كرسي مكتب», «عم بدوّر عن لابتوب», «ادور على سماعات»: looking for a thing, said as people say it. */
const LOOKING_FOR = /^(?:(?:انا|لسه|هلا|والله)\s+)*(?:(?:عم|قاعد|قاعده|جالس|جالسه)\s+)?(?:بدور|بدوّر|ادور|ندور|بندور|دايره?|مدور|بفتش|افتش|عم\s+دور)\s+(?:لي\s+)?(?:علي|على|عن)\s+(.{2,80})$/u;
/** «أرخص كرسي مكتب»: a product with an order, not a question about the results shown («أرخص واحد», «الأرخص»). */
const CHEAPEST_OF = /^(?:(?:شو|وين|اعطني|اعطيني|هات)\s+)?ارخص\s+(?!(?:من|شي|شيء|اشي|واحد|واحده|سعر|عرض|عروض|منتج|نتيجه|خيار|اعلان|فيهم|منهم|باقه|اشتراك|ترويج|توصيل|شحن|\d)(?:\s|$))([^\d].{2,60})$/u;

/** A plain request to look for something, in the one form every search path reads; undefined when it is not one. */
export function lookingFor(message: string): string | undefined {
  const text = contextText(message).replace(/[؟?!.،,]+$/u, "").trim();
  const item = LOOKING_FOR.exec(text)?.[1];
  if (item) return `ابحث عن ${item}`;
  const cheapest = CHEAPEST_OF.exec(text)?.[1];
  return cheapest ? `ابحث عن ارخص ${cheapest}` : undefined;
}

export function spokenCommand(message: string): string {
  const text = contextText(message);
  if (!text || text.length > 160) return message;
  for (const { pattern, command } of connectStoreLinkEnabled() ? [...COMMANDS, ...CONNECT_COMMANDS] : COMMANDS) {
    const match = pattern.exec(text);
    if (match) return typeof command === "string" ? command : command(match);
  }
  const looking = lookingFor(message);
  if (looking) return looking;
  const offers = OFFERS_ON.exec(text);
  if (offers) {
    const topic = offers[1]!.replace(/^ال/u, "");
    return `ابحث عن ${BROKEN_PLURAL[topic] ?? topic}`;
  }
  if (BUYER_WANT.test(text)) {
    const rest = text.replace(FILLER, "").replace(/\s+/gu, " ").replace(/\sو(رخيص|رخيصه)(?=\s|$)/u, " $1").trim();
    if (rest !== text && rest.split(" ").length >= 2) return rest;
  }
  return message;
}
