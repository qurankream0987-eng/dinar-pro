import { webSearchEnabled } from "./web-research";
import type { ToolResult } from "./tool-registry";

/**
 * Batch 2 (A6): capabilities Jassim does not have yet get one honest, deterministic answer that
 * says so and points to the nearest thing that exists, instead of a model guess or a pretended
 * result. Detection is narrow (explicit requests only), and nothing here calls a provider.
 */
export type UnavailableCapability =
  | "IMAGE_GENERATION"
  | "IMAGE_EDITING"
  | "LIVE_VOICE_CHAT"
  | "LONG_RECORDING_SUMMARY"
  | "PLACES_SEARCH"
  | "DEEP_WEB_SEARCH"
  | "TWO_IMAGE_COMPARISON"
  | "SELLER_RATING";

const IMAGE = "(?:ال)?(?:صور[ةه]|صوره|صور|رسم[ةه]?|شعار|لوجو|logo)";
const RULES: Array<{ id: UnavailableCapability; pattern: RegExp; answer: string }> = [
  {
    id: "SELLER_RATING",
    pattern: /^(?:(?:بدي|أ?ابي|أبي|اريد|أريد|كيف|وين|ممكن)\s+)?(?:[أا]?قي[ّ]?م|تقييم|[أا]عمل\s+تقييم|[أا]كتب\s+تقييم|[أا]عطي\s+تقييم)\s+(?:(?:لل|ال|هال|على\s+ال)(?:بائع|بايع|تاجر|متجر|محل)|هذا\s+البائع)(?:\s*[؟?.!])?$/u,
    answer: "تقييم البائع غير متاح بعد في جاسم. إن كانت عندك مشكلة في طلب من هذا البائع فقل «افتح لي شكوى على الطلب»، أو اكتب «طلباتي» لترى طلباتك.",
  },
  {
    id: "TWO_IMAGE_COMPARISON",
    pattern: /قارن\s+(?:لي\s+)?(?:بين\s+)?(?:ال)?صورت(?:ين|ان)|(?:ال)?فرق\s+بين\s+(?:ال)?صورت(?:ين|ان)|قارن\s+(?:بين\s+)?(?:هذه|هاي|هذي)\s+(?:ال)?صور[ةه]?\s+و|compare\s+(?:the\s+|these\s+)?two\s+(?:images|photos|pictures)/iu,
    answer: "مقارنة صورتين معًا غير متاحة بعد. البديل: أرسل كل صورة في رسالة مع سؤالك عنها، أو قارن بين عرضين من نتائج البحث بقول «قارن الأول والثاني».",
  },
  {
    id: "IMAGE_EDITING",
    pattern: new RegExp(`(?<!\\p{L})[وف]?ت?(?:عد[ّ]?ل|حس[ّ]?ن|نق[ّ]?ي|فلتر|غي[ّ]?ر\\s+لون|(?<!(?:ما|شو|ايش|إيش|وش|هو|عن|اي|أي|اعرف|أعرف|قديش)\\s+)لو[ّ]?ن|قص[ّ]?)\\s+(?:لي\\s+)?(?:هذه\\s+|هاي\\s+|هذي\\s+)?${IMAGE}|(?:احذف|أزل|ازل|شيل|امسح)\\s+(?:لي\\s+)?(?:ال)?خلفي[ةه]|(?:remove|edit)\\s+(?:the\\s+)?(?:background|image|photo)`, "iu"),
    answer: "تعديل الصور (القص، الخلفية، الألوان) غير متاح بعد. البديل: التقط صورة جديدة بإضاءة جيدة وخلفية بسيطة، وعند نشر الإعلان أراجع الصورة معك قبل النشر.",
  },
  {
    id: "IMAGE_GENERATION",
    pattern: new RegExp(`(?<!\\p{L})[وف]?ت?(?:ارسم|رسم|أرسم|اصنع|إصنع|سو[ّ]?ي|ولد|ول[ّ]?د|انشئ|أنشئ|صمم|صم[ّ]?م)\\s+(?:لي\\s+)?${IMAGE}|(?:توليد|انشاء|إنشاء)\\s+${IMAGE}|(?:generate|create|draw)\\s+(?:an?\\s+|me\\s+an?\\s+)?(?:image|picture|logo)`, "iu"),
    answer: "توليد الصور غير متاح بعد في جاسم. البديل: صف ما تريده بالكلمات وسأبحث لك عن عروض منشورة بصورها الحقيقية، أو ارفع صورة منتجك عند نشر إعلانك.",
  },
  {
    id: "LIVE_VOICE_CHAT",
    pattern: /(?:محادث|مكالم|دردش)[ةه]\s+صوتي[ةه]|(?:كلمني|كلّمني|احكي\s+معي|تكلم\s+معي|اتكلم\s+معك)\s+(?:بال)?صوت|(?:اتصل|رن)\s+(?:علي|عليّ|بي)\s+يا\s+جاسم|voice\s+(?:chat|call|mode)/iu,
    answer: "المحادثة الصوتية المباشرة غير متاحة بعد. البديل: اضغط زر الميكروفون لتحويل كلامك إلى نص، واضغط «استمع» تحت أي رد لسماعه.",
  },
  {
    id: "LONG_RECORDING_SUMMARY",
    pattern: /(?:لخ[ّ]?ص|تلخيص|فر[ّ]?غ|تفريغ)\s+(?:لي\s+)?(?:هذا\s+|هذه\s+)?(?:ال)?(?:تسجيل|تسجيلات|ريكورد|مقطع\s+(?:ال)?صوت|ملف\s+(?:ال)?صوت|بودكاست|محاضر[ةه]|اجتماع|مكالم[ةه])|summari[sz]e\s+(?:this\s+|the\s+)?(?:recording|audio|podcast|meeting)/iu,
    answer: "تلخيص التسجيلات الطويلة غير متاح بعد. البديل: سجّل رسالة قصيرة بالميكروفون (حتى دقيقة) فتتحول إلى نص، أو الصق النص المكتوب هنا.",
  },
  {
    id: "PLACES_SEARCH",
    pattern: /(?:اقرب|أقرب|وين|أين|فين)\s+(?:\S+\s+)?(?:مطعم|صيدلي[ةه]|مستشفى|كافي[هة]?|كوفي|بنك|صراف|محط[ةه]\s+(?:بنزين|وقود)|مسجد|فندق|مول)|(?:مطاعم|صيدليات|مستشفيات|فنادق|محطات)\s+(?:قريب[ةه]?|حولي|بالقرب)|(?:nearest|nearby)\s+(?:restaurant|pharmacy|hospital|cafe|bank|atm|gas\s+station|mosque|hotel)/iu,
    answer: "البحث عن الأماكن (مطاعم، صيدليات، محطات) غير متاح بعد. البديل: أبحث لك عن بائعين ومقدمي خدمات منشورين في جاسم داخل منطقتك، مثل «ابحث عن صيانة جوالات في خلدا».",
  },
  {
    id: "DEEP_WEB_SEARCH",
    pattern: /(?:بحث|ابحث)\s+(?:لي\s+)?(?:عميق|معمق|مع[ّ]?مق|موسع)|(?:ابحث|دور)\s+(?:لي\s+)?(?:\S+\s+){0,3}(?:في|على)\s+(?:ال)?(?:انترنت|إنترنت|نت|جوجل|قوقل|غوغل|ويب)(?:\s|$)|deep\s+(?:research|search)|search\s+the\s+web/iu,
    answer: "البحث العميق في الإنترنت غير متاح بعد. أبحث داخل جاسم فقط: في العروض المنشورة وطلباتك ومحادثاتك؛ قل لي ما تبحث عنه وسأبدأ من هنا.",
  },
];

/** The verb must start its word («تصمم», «وصمم»): «مصمم» and «يصمم» name someone else. */
/** «أبي أحد يصمم لي شعارًا», «أريد مصمم …», «مين يصمم شعارات»: hiring a person for image work is a service search, not a request to Jassim. */
const HIRES_SOMEONE = /(?:^|\s)(?:[أا]بي|[أا]بغ[ىي]|[أا]ريد|بدي|[أا]حتاج|محتاج|[أا]بحث\s+عن|[أا]دور(?:\s+على)?)\s+(?:لي\s+)?(?:[أا]حد[اًا]*|حدا|شخص[اًا]*|مصمم[ةه]?|رسام[ةه]?|مصور[ةه]?)(?=\s|$)|(?:^|\s)(?:مين|منو|من)\s+(?:اللي\s+)?(?:يصمم|يرسم|يسوي|يعمل|يصور|يعدل|بيصمم|بيرسم|بيعمل)/u;

export function unavailableCapability(message: string): { id: UnavailableCapability; answer: string } | undefined {
  const text = message.replace(/\s+/gu, " ").trim();
  if (!text || text.length > 400) return undefined;
  const hires = HIRES_SOMEONE.test(text);
  const rule = RULES.find((candidate) => !(hires && (candidate.id === "IMAGE_GENERATION" || candidate.id === "IMAGE_EDITING")) && !(candidate.id === "DEEP_WEB_SEARCH" && webSearchEnabled()) && candidate.pattern.test(text));
  return rule ? { id: rule.id, answer: rule.answer } : undefined;
}

export function unavailableCapabilityTurn(message: string): { tool: string; version: number; result: ToolResult } | undefined {
  const found = unavailableCapability(message);
  if (!found) return undefined;
  return {
    tool: "capabilityUnavailable",
    version: 1,
    result: { kind: "SURFACE", surface: "CLARIFY", query: { kind: "CAPABILITY_UNAVAILABLE", capability: found.id }, listings: [], prompt: found.answer } as ToolResult,
  };
}

