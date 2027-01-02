/**
 * Needs said without naming a product or a service (owner, 2027-01-01: «جاسم جعان شو في أكل»، «شعري طويل»،
 * «هاتفي انكسر»): Jassim understands what would help and looks for it, with no model.
 *
 * A small table in code maps the way a need is said to what is searched for, and to a warm line that says
 * what Jassim understood. It reads only short messages that name no product of their own, so «بدي لابتوب
 * لأن هاتفي انكسر» stays an ordinary search. What no line here knows still goes to the model, as before.
 * Nothing is written: with nothing found, Jassim only offers the next step in words.
 *
 * DINAR_IMPLICIT_NEEDS (off by default) switches it on.
 */
import { normalizeMarketplaceText } from "./arabic-normalization";

export const implicitNeedsEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_IMPLICIT_NEEDS?.trim().toLowerCase() === "true";

export type ImplicitNeed = {
  key: string;
  /** What is searched for, as if typed. */
  search: string;
  /** The line shown above what was found. */
  found: string;
  /** The line when nothing was found: the next step, offered in words only. */
  empty: string;
};

const SERVICE_NEXT = (what: string) =>
  `ما لقيت ${what} منشور في جاسم حاليًا. إذا بتحب، قول «أحتاج ${what}» وبنشر طلبك على لوحة الخدمات بعد ما توافق، وبيردوا عليك أصحاب الخدمة.`;

const NEEDS: { key: string; when: RegExp; need: Omit<ImplicitNeed, "key"> }[] = [
  {
    key: "HUNGRY",
    when: /(?:^|\s)(?:جعان|جعانه|جوعان|جوعانه|جائع|جائعه|ميت جوع|ميته جوع|بموت جوع|جوعت|جعت)(?=\s|$)|(?:^|\s)شو في (?:اكل|أكل)(?=\s|$)|(?:^|\s)بدي (?:اكل|أكل|اتغدى|اتعشى|افطر)$/u,
    need: {
      search: "مطعم",
      found: "شكلك جوعان، هاي أماكن أكل في جاسم ممكن تعجبك. اختار اللي بيناسبك وأنا بكمّل معك الطلب.",
      empty: "شكلك جوعان، بس ما لقيت مطاعم منشورة في جاسم حاليًا. إذا بتقولي شو نفسك تاكل، بدوّرلك عليه بالاسم.",
    },
  },
  {
    key: "THIRSTY",
    when: /(?:^|\s)(?:عطشان|عطشانه|ميت عطش|بموت عطش)(?=\s|$)/u,
    need: {
      search: "مشروبات",
      found: "شكلك عطشان، هاي مشروبات في جاسم ممكن تعجبك.",
      empty: "ما لقيت مشروبات منشورة في جاسم حاليًا. إذا بتقولي شو بدك تشرب، بدوّرلك عليه بالاسم.",
    },
  },
  {
    key: "HAIRCUT",
    when: /(?:^|\s)(?:شعري|دقني|ذقني|لحيتي)\s+(?:طويل|طويله|طول|طال|طالت|كبير|كبرت|كبر)(?=\s|$)|(?:^|\s)بدي (?:احلق|أحلق|اقص شعري|أقص شعري)(?=\s|$)/u,
    need: {
      search: "حلاق",
      found: "شكلك بحاجة لحلاق، هاي صالونات وحلاقين في جاسم ممكن يناسبوك.",
      empty: SERVICE_NEXT("حلاق"),
    },
  },
  {
    key: "PHONE_REPAIR",
    when: /(?:^|\s)(?:هاتفي|تلفوني|تلفوني|جوالي|موبايلي|تليفوني|شاشه جوالي|شاشه تلفوني|شاشه هاتفي|شاشتي)\s+(?:انكسر|انكسرت|مكسور|مكسوره|خرب|خربت|خربان|خربانه|تعطل|تعطلت|معطل|معطله|طفى|ما بيشتغل|ما يشتغل|ما بيشحن)(?=\s|$)/u,
    need: {
      search: "صيانة هواتف",
      found: "سلامتك، هاي محلات صيانة هواتف في جاسم ممكن تصلحلك إياه. وإذا بتحب، بدوّرلك كمان على هاتف بديل.",
      empty: SERVICE_NEXT("صيانة هواتف"),
    },
  },
  {
    key: "LAPTOP_REPAIR",
    when: /(?:^|\s)(?:لابتوبي|اللابتوب|كمبيوتري|الكمبيوتر)\s+(?:انكسر|مكسور|خرب|خربان|تعطل|معطل|ما بيشتغل|ما يشتغل|ما بيشحن)(?=\s|$)/u,
    need: {
      search: "صيانة لابتوب",
      found: "سلامتك، هاي أماكن صيانة لابتوب وكمبيوتر في جاسم ممكن تساعدك.",
      empty: SERVICE_NEXT("صيانة لابتوب"),
    },
  },
  {
    key: "CAR_REPAIR",
    when: /(?:^|\s)(?:سيارتي|السياره|الموتور|الكوشوك|الكفر|الاطار)\s+(?:خربت|خربانه|عطلت|تعطلت|معطله|بنشر|بنشرت|ما بتشتغل|ما تشتغل|ما بتدور|طفت)(?=\s|$)/u,
    need: {
      search: "ميكانيكي",
      found: "سلامتك، هاي ورش وميكانيكيين في جاسم ممكن يساعدوك.",
      empty: SERVICE_NEXT("ميكانيكي"),
    },
  },
  {
    key: "AC_REPAIR",
    when: /(?:^|\s)(?:المكيف|مكيفي|التكييف|الثلاجه|ثلاجتي|الغساله|غسالتي)\s+(?:خرب|خربان|خربانه|تعطل|تعطلت|معطل|معطله|ما بيبرد|ما يبرد|ما بتشتغل|ما بيشتغل)(?=\s|$)/u,
    need: {
      search: "صيانة أجهزة منزلية",
      found: "سلامتك، هاي فنيين صيانة أجهزة منزلية في جاسم ممكن يساعدوك.",
      empty: SERVICE_NEXT("فني صيانة"),
    },
  },
  {
    key: "PLUMBER",
    when: /(?:^|\s)(?:في تسريب|فيه تسريب|الحنفيه بتنقط|الحنفيه خربانه|المواسير|الماسوره|المجلى مسدود|المغسله مسدوده|الحمام مسدود)(?=\s|$)/u,
    need: {
      search: "سباك",
      found: "هاي سباكين في جاسم ممكن يساعدوك بسرعة.",
      empty: SERVICE_NEXT("سباك"),
    },
  },
  {
    key: "ELECTRICIAN",
    when: /(?:^|\s)(?:الكهربا|الكهرباء|الكهربه)\s+(?:قطعت|مقطوعه|فاصله|بتفصل|خربانه)(?=\s|$)/u,
    need: {
      search: "كهربائي",
      found: "هاي كهربائيين في جاسم ممكن يساعدوك.",
      empty: SERVICE_NEXT("كهربائي"),
    },
  },
  {
    key: "MOVING",
    when: /(?:^|\s)(?:بدي|ابي|أبي|بدنا)\s+(?:انقل|أنقل|ننقل)\s+(?:عفشي|اغراضي|أغراضي|العفش|الاغراض|بيتي)(?=\s|$)|(?:^|\s)(?:عزال|عزاله)(?=\s|$)/u,
    need: {
      search: "نقل عفش",
      found: "هاي شركات نقل عفش في جاسم ممكن تناسبك.",
      empty: SERVICE_NEXT("نقل عفش"),
    },
  },
];

/** The most words a need is said in: a longer message says more than a need and is read as it is. */
const MAX_WORDS = 7;
/** A message that names what it wants («بدي لابتوب») or asks to sell is not an unsaid need. */
const NAMES_ITS_OWN = /(?:^|\s)(?:ابحث|دور|دوري|ورني|اعرض|ابيع|أبيع|للبيع|انشر|أنشر|اشتري|أشتري|بدي اشتري|اطلب|أطلب|احتاج|أحتاج)(?=\s|$)/u;

export function implicitNeedOf(message: string): ImplicitNeed | null {
  const text = normalizeMarketplaceText(message).replace(/^(?:يا\s+)?(?:جاسم|دينار)\s*/u, "").trim();
  if (!text || text.split(/\s+/u).length > MAX_WORDS || NAMES_ITS_OWN.test(text)) return null;
  const hit = NEEDS.find((row) => row.when.test(text));
  return hit ? { key: hit.key, ...hit.need } : null;
}
