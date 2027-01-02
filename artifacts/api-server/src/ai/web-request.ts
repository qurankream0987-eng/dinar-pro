/**
 * «ابحث في الإنترنت عن …» asks for one thing: a web search. The server runs it before the model is
 * asked, so the words «سأبحث لك الآن» are never the whole answer, and the turn needs one model call
 * instead of two. Words with nothing to look for («ابحث عنه في النت») stay with the model, which
 * knows what came before them.
 */
const L = "(?<![\\p{L}\\p{M}])", R = "(?![\\p{L}\\p{M}])";
const VERB = "(?:ا?بحث|دو?ر|فت[ّ]?ش|سيرش|جوجل|قوقل|search|google|look)(?:\\s*ل[يناه]{1,2})?(?:\\s+up)?";
const WEB = "(?:(?:في|على|عبر|من|ب|on|in)\\s*)(?:the\\s+|ال)?(?:[إا]نترن[يت]ت?|نت|ويب|جوجل|قوقل|google|web|internet|online)";
const ASKS = new RegExp(`${L}${VERB}${R}`, "iu");
const WHERE = new RegExp(`${L}${WEB}${R}`, "iu");
/** «فني يصلح مشكلة في النت»: the internet is the subject, not the place to look. */
const ABOUT_THE_NET = /مشكل|يصلح|تصليح|ضعيف|بطيء|بطي|مقطوع|راوتر|باق[ةه]/u;
const LEAD = /^(?:(?:يا\s+)?جاسم|لو\s+سمحت|من\s+فضلك|ممكن|please|بدي|أريدك|اريدك|أن|تبحث)[\s،,]+/iu;
const ONLY_POINTS = /^(?:عن\s+)?(?:هذا|هذه|هاد|هاي|هاذا|ذلك|نفسه|نفسها|المنتج|الموضوع|it|this|that)?$|^عن(?:ه|ها|هم)$/iu;

/** What to look for on the web, or undefined when the message is no plain request for it. */
export function webSearchQuery(message: string): string | undefined {
  // «ابحث» with any prefix: تبحث، نبحث، ابحثلي.
  const text = message.replace(/[\u064B-\u0652\u0640]/gu, "").replace(/\s+/gu, " ").trim();
  if (text.length > 300 || !ASKS.test(text) || !WHERE.test(text) || ABOUT_THE_NET.test(text)) return undefined;
  let rest = text.replace(WHERE, " ").replace(ASKS, " ").replace(/\s+/gu, " ").trim();
  for (let before = ""; before !== rest; ) { before = rest; rest = rest.replace(LEAD, "").replace(/^[\s:،,.؛-]+|[\s:،,.؛؟?!-]+$/gu, "").replace(/^(?:و\s+|لي\s+|for\s+|about\s+)/iu, "").trim(); }
  if (ONLY_POINTS.test(rest)) return undefined;
  rest = rest.replace(/^عن\s+/u, "").trim();
  return rest.length >= 3 && rest.length <= 200 ? rest : undefined;
}

/** A reply that announces a web search and ends there. One about the market's own listings is another search. */
export function promisesWebSearch(reply: string): boolean {
  const text = reply.trim();
  if (!text || text.length > 260 || /سوق|عروض|العرض|إعلان|اعلان|منشور|listing|market/iu.test(text)) return false;
  return /(?<!\p{L})(?:س[أا]بحث|(?:رح|راح|سوف|ح|بدي)\s*[أا]بحث|ب[أا]بحث|جاري البحث|i(?:'|’)?(?: wi)?ll (?:search|look)|let me (?:search|look)|searching)/iu.test(text);
}
