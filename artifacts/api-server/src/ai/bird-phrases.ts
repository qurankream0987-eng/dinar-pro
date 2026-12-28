/**
 * The many ways to call Jassim Bird without its full name, behind DINAR_BIRD_ON_REQUEST: a player who
 * wants to play and win, a seller who wants the bird to carry their product, and «what can it do?».
 * Reads text normalized by normalizeBirdText (أ/إ/آ → ا, ة → ه, digits folded, no punctuation).
 *
 * Every pattern is the whole message, so an ordinary sentence about a pet bird, a prize or a contest
 * («طائر كناري للبيع», «كيف أربح من التجارة») stays with the conversation.
 */
/** LIST: the bird asked for in general, or a named store's («الخاص بمطعم النخيل»); the running campaigns answer it. */
export type BirdIntent = "PLAY" | "PROMOTE" | "HUB" | "LIST";

const LEAD = "(?:(?:يا\\s+)?جاسم\\s+)?(?:(?:طيب|يلا|هلا|مرحبا|لو\\s+سمحت)\\s+)?";
const TAIL = "(?:\\s+(?:الان|الحين|هلا|هلق|هسا|اليوم|لو\\s+سمحت|من\\s+فضلك|يا\\s+جاسم|جاسم))*";
const WANT = "(?:(?:انا\\s+)?(?:بدي|ابي|ابغي|اريد|حاب|حابب|ودي|عايز|عاوز|ممكن|نفسي|خليني|كيف|شلون|وين)\\s+(?:ان\\s+|اقدر\\s+|بقدر\\s+|ممكن\\s+)?)";
/** Without «ال» or Jassim's name it may be a pet, so these forms need one of the two. */
const THE_BIRD = "(?:الطا(?:ئ|ي|ء)ر(?:\\s+(?:تبع\\s+)?جاسم)?|طا(?:ئ|ي|ء)ر\\s+جاسم|جاسم\\s+(?:ال)?طا(?:ئ|ي|ء)ر|جاسم\\s+بيرد|jassim\\s+bird|صقر\\s+جاسم)";
const PRIZES = "(?:ال)?(?:جائزه|جايزه|جوائز|جوايز|هديه|هدايا)";
const CONTESTS = "(?:ال)?(?:مسابقه|مسابقات|تحدي|تحديات|سحب|سحوبات)";
const MINE = "(?:(?:ل|ع|علي\\s+|عن\\s+|مع\\s+|في\\s+)?\\s*(?:ال)?(?:منتجي|منتجاتي|اعلاني|اعلاناتي|متجري|محلي|بضاعتي|سلعتي|خدمتي|مشروعي|عروضي|زبائني|زباءني|زبايني|عملائي|عملاءي|عملايي)|(?:للزبائن|للزباءن|للزباين|للعملاء|للناس|للمشترين|للمتابعين|لمنتجي|لاعلاني|لمتجري|لبضاعتي|لزبائني|لزبايني|لعملائي))";
const PROMOTE = "(?:روج|روجلي|روج\\s+لي|اروج|ترويج|اعلن|اعلنلي|اعلن\\s+لي|اعلان|دعايه|سوق|سوقلي|سوق\\s+لي|اسوق|تسويق|بيع|بيعلي|بيع\\s+لي|ابيع|انشر|اعرض|طير|اطير|ابعث|ارسل)";
const MAKE = "(?:اعمل|اعملي|اعمل\\s+لي|سوي|سويلي|سو|اسوي|انشئ|انشي|انشء|اطلق|جهز|جهزلي|ابدا|ابدء|نظم|انظم|حط|احط)";
const GIVE = "(?:اعطي|اوزع|وزع|اقدم|اهدي|احط|حط)";

const whole = (...bodies: string[]) => new RegExp(`^${LEAD}(?:${bodies.join("|")})${TAIL}$`, "u");

const PLAY = whole(
  // «العب واربح», «بدي أربح», «كيف أربح جائزة معك», «بدي ألعب وأربح»
  `${WANT}?(?:العب|نلعب)\\s+و\\s*(?:اربح|اكسب|افوز)(?:\\s+${PRIZES})?(?:\\s+(?:معك|مع\\s+جاسم|من\\s+جاسم|بجاسم))?`,
  "(?:(?:انا\\s+)?(?:بدي|ابي|ابغي|اريد|حاب|حابب|ودي|عايز|عاوز|نفسي)\\s+(?:ان\\s+)?)(?:اربح|افوز|اكسب)",
  `${WANT}?(?:اربح|بربح|افوز|بفوز|اكسب|بكسب)\\s+(?:ب)?${PRIZES}(?:\\s+(?:معك|مع\\s+جاسم|من\\s+جاسم|بجاسم|هون|هنا))?`,
  `${WANT}?(?:اربح|بربح|افوز|بفوز|اكسب|بكسب)\\s+(?:معك|مع\\s+جاسم|من\\s+جاسم|بجاسم)`,
  `${WANT}(?:العب|نلعب)(?:\\s+(?:معك|مع\\s+جاسم|لعبه|(?:ب|مع\\s+|علي\\s+)?${THE_BIRD}))?`,
  `العب(?:\\s+(?:معي|معك|مع\\s+جاسم|(?:ب|مع\\s+)?${THE_BIRD}))`,
  // «في جوائز؟», «شو المسابقات اليوم؟», «بدي مسابقة», «عندك تحديات»
  `(?:في|فيه|هل\\s+(?:في|فيه|يوجد|عندك)|عندك|عندكم|شو|ايش|وش|شنو|ما\\s+هي)\\s+(?:${PRIZES}|${CONTESTS})(?:\\s+(?:عندك|عندكم|المتاحه|الموجوده))?`,
  `(?:بدي|ابي|ابغي|اريد|هات|هاتلي|جيب|جيبلي|اعطني|عطني|ادخلني|شاركني|اشترك|اشارك|ابدا)\\s+(?:في\\s+|ب)?(?:${CONTESTS}|سؤال\\s+و\\s*جائزه)(?:\\s+جاسم)?`,
  "المسابقات|التحديات|جوائز\\s+جاسم|مسابقات\\s+جاسم|تحديات\\s+جاسم",
  // «وين الطائر؟», «نادي الطائر», «طيّر الطائر», «خلي الطائر يطير», «الطائر»
  `(?:(?:بدي|ابي|ابغي|اريد|ممكن)\\s+)?(?:وين|اين|فين|ناد|نادي|نادي\\s+لي|ناديلي|نده|اندهلي|استدعي|استدع|هات|هاتلي|جيب|جيبلي|طير|طيرلي|اطلب|اطلع|طلع|ارسل|ابعث|ابعثلي|شغل|افتح|ورني|وريني|فرجيني|اشوف|شوف|بدي|ابي|ابغي|اريد)\\s+(?:لي\\s+)?${THE_BIRD}`,
  `خلي\\s+${THE_BIRD}\\s+(?:يطير|يجي|ياتي|يظهر|يطلع|يزورني)(?:\\s+(?:لي|عندي))?`,
  "الطا(?:ئ|ي|ء)ر|طير\\s+يا\\s+جاسم|(?:يا\\s+)?جاسم\\s+طير",
);

const PROMOTE_WITH_BIRD = whole(
  // «روّج لي بالطائر», «أعلن عن منتجي مع جاسم الطائر», «روّج بالطائر لإعلاني «طاولة»»
  `${WANT}?${PROMOTE}(?:\\s+(?:ل|عن\\s+|علي\\s+)?\\S+){0,3}?\\s+(?:ب|مع\\s+|علي\\s+|عبر\\s+|عن\\s+طريق\\s+)${THE_BIRD}(?:\\s+.{1,120})?`,
  `خلي\\s+${THE_BIRD}\\s+(?:يروج|يعلن|يسوق|يبيع|يطير|يحكي|يعرض)\\s+(?:ل|عن\\s+|ب|مع\\s+)?\\s*${MINE}`,
  `(?:بدي|ابي|ابغي|اريد)\\s+${THE_BIRD}\\s+(?:يروج|يعلن|يسوق|يبيع|يعرض|ل|عن)\\s*.{1,80}`,
  `${WANT}?${MAKE}\\s+(?:لي\\s+)?(?:حمله\\s+)?${THE_BIRD}\\s+${MINE}`,
  // «سوي مسابقة على منتجي», «حملة جوائز لزبائني», «بدي أعطي جوائز للزباين»
  `(?:${WANT}?${MAKE}|بدي|ابي|ابغي|اريد)\\s+(?:لي\\s+)?(?:حمله\\s+)?(?:${CONTESTS}|جوائز|جوايز|هدايا)\\s+${MINE}`,
  `${WANT}?${GIVE}\\s+(?:جوائز|جوايز|جائزه|جايزه|هدايا|هديه|كوبونات|كوبون)\\s+${MINE}`,
  `(?:${WANT}?${MAKE}\\s+(?:لي\\s+)?)?حمله\\s+(?:جوائز|جوايز|مسابقه|تحدي)(?:\\s+${MINE})?`,
  `${WANT}?(?:اروج|اسوق|اعلن|اجذب\\s+زبائن|اجذب\\s+زباين)(?:\\s+(?:عن\\s+)?${MINE})?\\s+(?:ب|ب\\s*ال)?(?:جوائز|جوايز|مسابقه|تحدي|هدايا)`,
);

const HUB = whole(
  // «شو جاسم الطائر؟», «كيف أستخدم الطائر», «شو أقدر أعمل مع جاسم الطائر؟»
  `(?:شو|ايش|وش|شنو|ما|من|مين)\\s+(?:هو\\s+|هاد\\s+|هذا\\s+|يعني\\s+|قصه\\s+|فائده\\s+|فايده\\s+)?${THE_BIRD}`,
  `(?:كيف|شلون)\\s+(?:يعمل|بيشتغل|يشتغل|استخدم|بستخدم|استعمل|بستعمل|استفيد\\s+من|بستفيد\\s+من)\\s+${THE_BIRD}`,
  `(?:احكيلي|خبرني|اخبرني|حدثني|اشرح\\s+لي|اشرحلي|كلمني)\\s+(?:اكثر\\s+|شوي\\s+)?عن\\s+${THE_BIRD}`,
  `(?:شو|ايش|وش|ماذا|شنو)\\s+(?:بقدر|اقدر|ممكن|استطيع)\\s+(?:ان\\s+)?(?:اعمل|اسوي|افعل)\\s+(?:مع\\s+|ب)${THE_BIRD}`,
  `(?:خيارات|قائمه)\\s+${THE_BIRD}`,
);

const SHOW = "(?:(?:انا\\s+)?(?:بدي|ابي|ابغي|اريد|حاب|حابب|ودي|عايز|عاوز|ممكن|نفسي|محتاج|احتاج|بدنا|نريد|اعرض|اعرضلي|ورني|وريني|فرجيني|شوف|اشوف|اعطني|عطني|اعطيني|عطيني|اطلب\\s+منك|بطلب\\s+منك|طلبت(?:\\s+منك)?)\\s+(?:ان\\s+)?(?:(?:اري|اشوف|اشاهد)\\s+)?(?:لي\\s+)?)";
const BIRD_CAMPAIGN = `(?:(?:حمله|حملات)\\s+)?${THE_BIRD}`;

// «أريد جاسم الطائر», «اعرض حملات جاسم الطائر الموجودة», «جاسم الطائر»
const LIST = whole(`${SHOW}${BIRD_CAMPAIGN}(?:\\s+(?:الموجوده|المتاحه|الحاليه|الجاريه|كلها))?`, "(?:يا\\s+)?جاسم\\s+(?:ال)?طا(?:ئ|ي|ء)ر");

const PLACE = "(?:مطعم|محل|متجر|شركه|مقهي|كافيه|كوفي|معرض|سوبرماركت|بقاله|صيدليه|مخبز|حلويات|مؤسسه|صاحب|رجل|شخص|تاجر|بائع|بايع|سيد|استاذ|حساب)";
// «أريد جاسم الطائر الخاص بمطعم النخيل», «… تبع محل أحمد», «… لمتجر الورد»
const NAMED = new RegExp(
  `^${LEAD}${SHOW}?${BIRD_CAMPAIGN}\\s+(?:(?:ال)?(?:خاص|خاصه|تابع|تابعه)\\s+(?:ب|ل(?!ل)|لل|الي\\s+)?|(?:تبع|حق|بتاع|من|عند)\\s+|ل(?=(?:ل)?${PLACE}\\s))(.{1,80}?)${TAIL}$`,
  "u",
);
const OWN = /^(?:ي|نا|(?:ال)?(?:منتجي|منتجاتي|اعلاني|اعلاناتي|متجري|محلي|مطعمي|شركتي|بضاعتي|سلعتي|خدمتي|مشروعي|عروضي))(?:\s|$)/u;
const NAME_LEAD = new RegExp(`^(?:(?:ال|ل)?(?:${PLACE}|منتج|اعلان|واحد|اسم)|اسمه|اسمها|المسمي|يدعي|يسمي)\\s+`, "u");

/** The store, person or product whose bird was asked for; undefined for a general request or the seller's own. */
export function birdNamedStore(normalized: string): string | undefined {
  if (normalized.length > 200) return undefined;
  let name = NAMED.exec(normalized)?.[1]?.trim();
  if (!name || OWN.test(name)) return undefined;
  while (NAME_LEAD.test(name)) name = name.replace(NAME_LEAD, "");
  return name;
}

const words = (text: string) => text.split(/\s+/u).filter(Boolean).map((word) => (word.startsWith("ال") && word.length > 3 ? word.slice(2) : word));

/** Every word of the asked name is in the advertiser's name or the product's title (both normalized). */
export function birdNameMatches(name: string, advertiser: string, productTitle: string): boolean {
  const asked = words(name);
  return asked.length > 0 && [advertiser, productTitle].some((text) => { const known = new Set(words(text)); return asked.every((word) => known.has(word)); });
}

/** «نعم», «أريد أن أروّج», «روّج لمنتجي»: the answer to the question that ends the list of campaigns. */
export const ANSWERS_PROMOTE = new RegExp(`^(?:(?:نعم|ايوه|ايوا|اه|اكيد|طبعا|بلي)(?:\\s+(?:${WANT})?(?:${PROMOTE}|ان\\s+اروج)(?:\\s+${MINE})?)?|${WANT}?(?:اروج|روج|روجلي|ترويج|الترويج)(?:\\s+(?:لي|${MINE}))?)${TAIL}$`, "u");

/** Seller first: «روّج لي بالطائر» also names the bird. */
export function birdIntent(normalized: string): BirdIntent | undefined {
  if (normalized.length > 200) return undefined;
  if (HUB.test(normalized)) return "HUB";
  if (birdNamedStore(normalized)) return "LIST";
  if (PROMOTE_WITH_BIRD.test(normalized)) return "PROMOTE";
  if (LIST.test(normalized)) return "LIST";
  return PLAY.test(normalized) ? "PLAY" : undefined;
}
