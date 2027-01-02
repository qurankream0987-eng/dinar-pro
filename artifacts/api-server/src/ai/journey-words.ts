/**
 * Joining Jassim in everyday words (DINAR_JOURNEY_WORDS, off by default): a supplier, a shop, a driver, a
 * delivery company, an employer or an advertiser says it their way and reaches the command Jassim already
 * has. Read by code, no model. Nothing here writes: each command keeps its own review and permission, and
 * the stored message is unchanged.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { db, messages } from "@workspace/db";
import { ProductControlPayload } from "@workspace/api-zod/conversation-runtime";
import { sheetImportEnabled, sheetTemplateEnabled } from "../lib/catalog-import/flag";
import { businessIntent } from "./business-intent";
import { contextText } from "./context-intent";
import type { ToolResult } from "./tool-registry";

export const journeyWordsOn = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_JOURNEY_WORDS?.trim().toLowerCase() === "true";

const WANT = "(?:(?:انا\\s+)?(?:بدي|اريد|ابي|ابغي|ابغى|حاب|حابب|ودي|ممكن|نبي|بدنا|نريد)\\s+(?:ان\\s+)?)";
const SUPPLIER = "(?:مورد|موزع|تاجر\\s+جمله|بائع\\s+جمله)";
const PLACE = "(?:نشاطي(?:\\s+(?:ال)?تجاري)?|محلي|متجري|شركتي|مؤسستي|مطعمي|مشروعي)";
const rule = (pattern: string, command: string | ((match: RegExpExecArray, said: string) => string)) => ({ pattern: new RegExp(`^${pattern}$`, "u"), command });

/** The tail of the sentence as it was typed: a place or a job title is shown to people, so its letters stay. */
const asSaid = (tail: string, said: string) => said.trim().replace(/[؟?!.،,:]+$/u, "").split(/\s+/u).slice(-tail.split(" ").length).join(" ");

const COMMANDS = [
  // «بدي أرفع قائمة منتجاتي», «كيف أرسل أسعاري؟», «أعطني نموذج القائمة»
  rule(`(?:(?:${WANT}|كيف\\s+))?(?:ارفع|ارسل|ابعت|ابعث|انزل|اضيف|احمل)\\s+(?:لكم\\s+|لك\\s+)?(?:(?:قائمه|ملف|كتالوج|جدول|ليسته)\\s+)(?:ال)?(?:منتجات|اسعار|بضاعه|اصناف|منتجاتي|اسعاري|بضاعتي|اصنافي)`, "قالب excel للمنتجات"),
  rule("(?:اعطني|اعطيني|هات|ابعت\\s*لي|ارسل\\s*لي|بدي|اريد|ابي|وين)\\s+(?:ال)?(?:نموذج|قالب)\\s+(?:ال)?(?:قائمه|كتالوج|اصناف)", "قالب excel للمنتجات"),
  // «وين وصل ربط متجري؟»
  rule("(?:(?:وين|شو|وش|ايش|كيف|لوين)\\s+(?:وصل|صار(?:\\s+(?:ب|في|على|علي))?|وضع))\\s*(?:ال)?(?:ربط)\\s+(?:متجري|موقعي|محلي)(?:\\s+(?:مع|ب)\\s*جاسم)?", "حاله متجري"),
  // «مناطقي خلدا والجبيهة»
  rule("(?:مناطقي|مناطق\\s+(?:توصيلي|شغلي))\\s+(?:هي\\s+)?(.{2,120})", (match, said) => `مناطق عملي: ${asSaid(match[1]!, said)}`),
  // «كم سعر الإعلان المميز؟»
  rule("(?:كم|شو|بكم|ما|ايش|وش)\\s+(?:(?:هو\\s+)?(?:سعر|تكلفه|يكلف|بكلف)\\s+)?(?:ال)?(?:اعلان|اعلانات)(?:\\s+(?:ال)?(?:مميز|ممول|مروج|مميزه|ممولة|ممولين))?(?:\\s+(?:عندكم|بجاسم|في\\s+جاسم))?", "انواع الاعلانات"),
  // «بكم إعلان الواجهة؟», «كم سعر الإعلان الجانبي؟»: that placement's own price from the catalog
  ...[["(?:واجهه(?:\\s+(?:ال)?رئيسيه)?|رئيسي|بانر|صفحه\\s+(?:ال)?(?:رئيسيه|اولي))", "ما فائدة الإعلان الرئيسي"], ["(?:جانبي|شريط\\s+(?:ال)?جانبي)", "ما فائدة الإعلان الجانبي"]].map(([place, command]) =>
    rule(`(?:بكم|كم|شو|قديش|ايش|وش|ما)\\s+(?:(?:هو\\s+)?(?:سعر|تكلفه|يكلف|بكلف)\\s+)?(?:(?:ال)?(?:اعلان|اعلانات)\\s+)?(?:في\\s+|ب|علي\\s+)?(?:ال)?${place}`, command!)),
  // «عندي شركة توصيل وبدي أنضم», «بدي أسجل شركة التوصيل تبعتي»
  rule(`(?:(?:انا\\s+)?(?:عندي|عندنا|لدي|لدينا|صاحب|املك)\\s+(?:شركه|مكتب)\\s+(?:ال|لل)?توصيل(?:\\s+و?\\s*${WANT}(?:انضم|ننضم|اسجل|نسجل|اسجلها|نسجلها|اشتغل|نشتغل|اشترك|نشترك)(?:\\s+.{1,30})?)?|${WANT}(?:اسجل|نسجل|اضيف)\\s+(?:شركه|شركتي|مكتب|مكتبي)\\s+(?:ال|لل)?توصيل(?:\\s+(?:تبعتي|تبعي|تاعتي|حقتي))?)`, "سجل شركة توصيل"),
  // «شو وضع طلبي كسائق؟»: their registration, not what they bought
  rule("(?:شو|وش|ايش|ما|كيف|وين)\\s+(?:هي\\s+|هو\\s+|وصل\\s+|صار\\s+(?:في\\s+|ب)?)?(?:وضع\\s+|حاله\\s+)?(?:طلبي|تسجيلي|ملفي)\\s+(?:ك\\s*)(?:سائق|سواق|مندوب|كابتن)(?:\\s+توصيل)?", "حالة تسجيلي كسائق"),
  // «شو في طلبات توصيل؟»: a driver's open jobs, never a product
  rule("(?:(?:شو|وش|ايش|هل|في|ورجيني|فرجيني|ارجيني)\\s+)+(?:ال)?(?:طلبات|مهام)\\s+(?:ال)?توصيل(?:\\s+(?:الان|هلا|اليوم|الحين))?", "اعرض لي طلبات توصيل"),
  // «بدي ألغي طلبي»: the order's own review, never a search for a product
  rule(`(?:${WANT}|كيف\\s+)(?:الغي|الغ|اكنسل|كنسل)\\s+(?:لي\\s+)?(?:طلبي|الطلب)`, "الغ طلبي"),
  // «بدي أشتكي على بائع»
  rule(`(?:(?:${WANT}|كيف\\s+)?(?:اشتكي|اقدم\\s+شكوي|اعمل\\s+شكوي|افتح\\s+شكوي)|عندي\\s+(?:شكوي|مشكله))(?:\\s+(?:علي|ضد|مع)\\s+(?:ال)?(?:بائع|بايع|تاجر|محل|متجر|طلب|طلبي))?`, "افتح لي شكوى على الطلب"),
  // «بدي إعلان ع الطير»
  rule(`${WANT}?(?:اعمل\\s+|اسوي\\s+|سوي\\s+)?(?:لي\\s+)?(?:اعلان|حمله|دعايه|ترويج|اعلن)\\s+(?:مع\\s+|في\\s+|ب|(?:ع|علي|على)\\s+)?(?:جاسم\\s+)?(?:ال)?(?:طير|طائر|طاير|عصفور)`, "انشئ حمله جاسم الطائر لمنتجي"),
  // «بدي حملة إعلانية لمتجري»
  rule(`${WANT}(?:اعمل\\s+|اسوي\\s+|سوي\\s+)?(?:حمله|اعلان|دعايه|ترويج)(?:\\s+(?:اعلانيه|ممول|ممولة|تسويقيه))?\\s+(?:ل|عن\\s+)(?:متجري|محلي|نشاطي)`, "روج لمتجري"),
  // «بدي أوظف محاسب في عمان», «محتاج أوظف سائق»
  rule(`(?:${WANT}|محتاج\\s+|احتاج\\s+)(?:اوظف|نوظف|اشغل|توظيف)\\s+(?!حالي|نفسي)(.{2,90})`, (match, said) => `انشر وظيفة ${asSaid(match[1]!, said)}`),
  // «مين قدم على وظيفتي؟»
  rule("(?:مين|من|كم\\s+(?:واحد|شخص)?|شو|وين|اعرض|ورني|ورجيني|فرجيني)\\s*(?:اللي\\s+|الذين\\s+)?(?:قدم|قدموا|تقدم|تقدموا|المتقدمين|المتقدمون)\\s+(?:علي|على|ل|الي)\\s*(?:ال)?(?:وظيفتي|وظيفه|وظائفي|شغلي)", "المتقدمين"),
];

const clean = (message: string) => contextText(message).replace(/[؟?!.،,:]+$/u, "").trim();

/** Pure: the command these words mean, or the words themselves. */
export function journeyCommand(message: string): string {
  if (!journeyWordsOn()) return message;
  const text = clean(message);
  if (!text || text.length > 160) return message;
  for (const { pattern, command } of COMMANDS) {
    const match = pattern.exec(text);
    if (match) return typeof command === "string" ? command : command(match, message);
  }
  return message;
}

const YES = /^(?:نعم|اي|ايوه|ايوا|اه|اكيد|تمام|موافق|طبعا|كمل|اكمل|يلا)(?:\s+(?:معي|عندي|املك|كل شي|كلهم|كلها|كمل|اكمل|التسجيل))*$/u;
const PAPERS = /^(?:(?:نعم|اي|ايوه|اه)\s+)?(?:انا\s+)?(?:معي|عندي|املك|لدي)\s+(?:كل\s+)?(?:ال)?(?:رخصه|رخصتي|رخص|اوراق|وثائق)(?=\s|$).*$/u;
const NOT_YET = /(?:^|\s)(?:لا|ما|مو|مش|ليس|بدون|منتهيه|منتهي|خلصت)(?:\s|$)/u;

/** Pure: a short answer to the question Jassim's last reply ended with, as the whole command. */
export function journeyAnswer(message: string, lastReply: string): string | undefined {
  const text = clean(message);
  if (!text || text.length > 120 || NOT_YET.test(text)) return undefined;
  if (/«أملك الرخصة والتأمين»/u.test(lastReply))
    return YES.test(text) || (PAPERS.test(text) && /تامين/u.test(text)) ? "أملك الرخصة والتأمين" : undefined;
  if (/^ملف عملك كسائق/u.test(lastReply) && YES.test(text)) return "سجلني سائق";
  if (/ما اسم الشركة؟/u.test(lastReply)) {
    const name = message.replace(/[.؟?!]+$/u, "").trim().replace(/^(?:(?:اسمها|إسمها|اسم الشركة|اسمنا|باسم|هي)\s*[:：]?\s*)+/u, "").replace(/^(?:شركة|شركه|مكتب)\s+/u, "").trim();
    return name.length >= 2 && name.length <= 60 && name.split(/\s+/u).length <= 6 ? `سجّل شركة توصيل باسم ${name}` : undefined;
  }
  const company = /ما رقم رخصة الشركة؟.*?«سجّل شركة توصيل باسم (.{2,80}?) رخصة 12345 في عمان»/u.exec(lastReply)?.[1];
  if (company) {
    const licence = /^(?:(?:رقم\s+)?(?:ال)?(?:رخصه|ترخيص|رخصتها|رخصتنا|رقمها|رقم)\s*(?:رقم\s+|هو\s+|:\s*)?)?([0-9A-Za-z][0-9A-Za-z/-]{1,39})(?:\s+(في\s+.{2,40}))?$/u.exec(text);
    return licence ? `سجّل شركة توصيل باسم ${company} رخصة ${licence[1]}${licence[2] ? ` ${licence[2]}` : ""}` : undefined;
  }
  return undefined;
}

/** One indexed read of the last reply, only for a short message and only with the switch on. */
export async function journeyAnswerIn(conversationId: string, message: string): Promise<string | undefined> {
  if (!journeyWordsOn() || message.length > 120) return undefined;
  const [last] = await db.select({ body: messages.body }).from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.actor, "ASSISTANT"))).orderBy(desc(messages.createdAt)).limit(1);
  return last?.body ? journeyAnswer(message, last.body) : undefined;
}

const SUPPLIER_SAYS = new RegExp(
  `^(?:(?:انا|احنا|نحن)\\s+${SUPPLIER}(?:ين)?(?:\\s+(?:و\\s*)?${WANT}(?:ابيع|نبيع|اسجل|نسجل|انضم|ننضم|اوزع|اعرض|اشترك)(?:\\s+.{1,40})?)?` +
    `|(?:كيف\\s+|${WANT})(?:اسجل|انضم|اصير|اشترك|اكون)\\s+(?:حالي\\s+|نفسي\\s+)?(?:ك\\s*)?${SUPPLIER}(?:\\s+.{1,30})?|(?:سجلني|سجلوني|تسجيل)\\s+(?:ك\\s*)?${SUPPLIER})$`,
  "u",
);

/** «أنا مورد وبدي أبيع جملة»: one card with the three ready ways in; nothing is created by it. */
export function executeSupplierStartTurn(message: string): { tool: string; version: number; result: ToolResult } | null {
  if (!journeyWordsOn() || !SUPPLIER_SAYS.test(clean(message))) return null;
  const title = "أهلًا بك موردًا في جاسم";
  const lines = [
    sheetImportEnabled() ? "ابدأ بأيها أسهل لك: سجّل اسم نشاطك، أو أرسل لي ملف منتجاتك وأسعارك هنا وأجهّزها لك للمراجعة." : "ابدأ بأيها أسهل لك: سجّل اسم نشاطك، أو اربط متجرك إن كان لك موقع.",
    "لا عمولة، والمحل يدفع لك مباشرة. ولا يُنشر صنف إلا بصورة حقيقية وبموافقتك.",
  ];
  const options = [
    { label: "سجّل نشاطي", message: "سجل نشاطي التجاري" },
    ...(sheetTemplateEnabled() ? [{ label: "نموذج قائمة المنتجات", message: "قالب Excel للمنتجات" }] : []),
    { label: "اربط متجري", message: "اربط متجري" },
  ];
  return notice(title, lines, options);
}

const notice = (title: string, lines: string[], options: { label: string; message: string }[]) => {
  const control = ProductControlPayload.parse({ view: "CONTROL_NOTICE", tone: "INFO", title, lines, options });
  return { tool: "productControl", version: 1, result: { kind: "SURFACE", surface: "CONTROL_NOTICE", resultSetId: randomUUID(), prompt: [title, ...lines].join(" "), query: {}, listings: [], control } as unknown as ToolResult };
};
const ORDERS = { label: "طلباتي", message: "طلباتي" };
const AD_PRICES = { label: "أسعار الإعلانات", message: "انواع الاعلانات" };

/** What Jassim charges, who holds the money, how to pay and how to close the account: the same answer every time. */
export function platformFactTurn(message: string): { tool: string; version: number; result: ToolResult } | null {
  if (!journeyWordsOn()) return null;
  const text = clean(message);
  if (/^(?:(?:كم|شو|ما|وش|ايش|قديش)\s+(?:هي\s+)?(?:نسبه\s+)?(?:ال)?(?:عموله|رسوم|نسبه)(?:\s+(?:جاسم|عندكم|بجاسم|علي\s+(?:ال)?بيع))?|(?:هل\s+)?(?:جاسم\s+)?(?:ب|ي|بي|ت|بت)?(?:اخذ|اخذوا|اخذو|خصم)(?:\s+جاسم)?\s+(?:عموله|نسبه)(?:\s+.{0,20})?|(?:هل\s+)?(?:في|فيه)\s+(?:عموله|رسوم)(?:\s+.{0,20})?)$/u.test(text))
    return notice("لا عمولة في جاسم", ["البيع والشراء بلا عمولة، وثمن المنتج يصل البائع كاملًا.", "المدفوع هو الاشتراك والإعلانات والإضافات لمن يريدها، وسعرها يظهر قبل الدفع."], [AD_PRICES, { label: "الاشتراكات", message: "كم سعر الاشتراك" }]);
  if (/^(?:هل\s+)?(?:جاسم\s+)?(?:ب|ي|بي)?(?:مسك|يمسك|حجز|يحجز|ياخذ|باخذ|يحتفظ\s+ب)(?:\s+جاسم)?\s*(?:فلوسي|الفلوس|مصاري|المصاري|مالي|المال|اموالي)$/u.test(text))
    return notice("جاسم لا يمسك مالك", ["تدفع للبائع مباشرة، وجاسم لا يستلم ثمن المنتج ولا يحتفظ به.", "ولا يرى جاسم بيانات بطاقتك."], [ORDERS]);
  if (/^(?:كيف|شو\s+طرق|ما\s+(?:هي\s+)?طرق|طرق)\s+(?:ادفع|بدفع|يتم\s+الدفع|الدفع|بقدر\s+ادفع)(?:\s+(?:عندكم|في\s+جاسم|بجاسم))?$/u.test(text))
    return notice("كيف تدفع؟", ["ثمن المنتج: للبائع مباشرة، بالطريقة التي يعرضها في إعلانه، مثل النقد عند الاستلام.", "الاشتراك والإعلان: من بطاقة الدفع هنا بعد أن ترى السعر.", "لا تحوّل مالًا قبل أن يقبل البائع طلبك."], [ORDERS, AD_PRICES]);
  if (new RegExp(`^(?:${WANT}|كيف\\s+)?(?:احذف|حذف|امسح|سكر|سكروا|اغلق|الغي|الغ)\\s+(?:لي\\s+)?(?:حسابي|الحساب)(?:\\s+(?:نهائيا|من\\s+جاسم|بجاسم))?$`, "u").test(text))
    return notice("حذف الحساب بيدك أنت", ["افتح «الإعدادات» من ملفك، وفي آخرها «حذف الحساب». لم يُحذف شيء الآن.", "إن كان لديك طلب مفتوح فأكمله أو ألغه أولًا.", "يمكنك قبل ذلك تنزيل نسخة من بياناتك."], [{ label: "صدّر بياناتي", message: "صدّر بياناتي" }, ORDERS]);
  return null;
}

const VERIFY_BUSINESS = new RegExp(`^${WANT}?(?:اوثق|وثق|توثيق|اعتمد|اعتماد|نوثق)\\s+(?:لي\\s+)?${PLACE}$`, "u");
/** «بدي أوثق نشاطي التجاري»: the papers of the business they have, else the start of one. */
export async function verifyBusinessCommand(message: string, hasBusiness: () => Promise<boolean>): Promise<string | undefined> {
  if (!journeyWordsOn() || !VERIFY_BUSINESS.test(clean(message))) return undefined;
  return (await hasBusiness()) ? "ارفع السجل التجاري" : "سجل نشاطي التجاري";
}

/** Pure: the business's papers, which are never the answer to «اكتب وصفًا» or «في أي مدينة؟». */
export function businessPaperwork(message: string): boolean {
  if (!journeyWordsOn()) return false;
  const intent = businessIntent(message, true);
  return intent?.kind === "UPLOAD_DOCUMENT" || (intent?.kind === "INFO" && Boolean(intent.legalName || intent.registrationNumber));
}

/** Pure: «انشر الوظيفة» said before the questions end asks to publish; it is not a skill or a title. */
export const asksToPublishJob = (message: string) => journeyWordsOn() && /^(?:يلا\s+)?(?:انشر|انشرها|انشري|نزلها|نزل)(?:\s+(?:ال)?(?:وظيفه|اعلان))?$/u.test(clean(message));
