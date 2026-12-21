/**
 * Module 4 — Privacy-First Interest-Based Ads Engine.
 * - Infers general categories ONLY (food, sports, electronics, ...).
 * - NEVER stores raw conversation text.
 * - HARD BAN on sensitive topics: health, religion, politics, finances,
 *   legal, adult, personal_crisis — even if explicitly mentioned.
 * - Clear "ممول" label, "لماذا أرى هذا؟" single sentence, and category opt-out.
 */
import { normalizeArabicCommerce } from "./normalize.ts";
import type {
  GeneralInterestCategory,
  InterestAdCandidate,
  InterestAdMatchResult,
  SensitiveTopic,
  UserInterestProfile,
} from "./types.ts";

export const CATEGORY_LABELS_AR: Record<GeneralInterestCategory, string> = {
  food: "المطاعم والطعام",
  sports: "الرياضة واللياقة",
  electronics: "الإلكترونيات",
  fashion: "الأزياء والملابس",
  home: "المنزل والأثاث",
  automotive: "السيارات",
  beauty: "العناية والجمال",
  travel: "السفر والفنادق",
  kids: "الأطفال والألعاب",
  books: "الكتب والتعليم",
};

const SENSITIVE_PATTERNS: Array<{ topic: SensitiveTopic; re: RegExp }> = [
  {
    topic: "health",
    re: /(?:^|\s)(?:ال|لل|بال)?(?:مرض|مريض|علاج|دواء|ادويه|طبيب|دكتور|مستشفي|عياده|صداع|سرطان|سكري|ضغط\s+الدم|اكتياب|نفسي|نفسيه|الم|حمل|تحليل\s+طبي|فحص\s+دم|عمليه\s+جراحيه|حساسيه|انسولين|لقاح|صحه|صحتي|مضاد\s+حيوي|اسعاف|قلب|كلي)(?:\s|$)/u,
  },
  {
    topic: "religion",
    re: /(?:^|\s)(?:ال|لل|بال)?(?:دين|اسلام|مسلم|قران|صلاه|صوم|زكاه|حج|عمره|مسجد|كنيسه|مسيحي|شيخ|فتوي|حلال|حرام|طائفه|مذهب|عقيده|دعاء|تبرع\s+ديني|رمضان|افطار\s+صايم|سنه|شيعه|ايمان|كفر)(?:\s|$)/u,
  },
  {
    topic: "politics",
    re: /(?:^|\s)(?:ال|لل|بال)?(?:سياسه|سياسي|انتخابات|حزب|برلمان|حكومه|وزير|رئيس|انقلاب|حرب|ثوره|معارضه|تصويت|مرشح|دستور|لاجئين|صراع\s+مسلح|مظاهره|مظاهرات|احزاب|سفاره)(?:\s|$)/u,
  },
  {
    topic: "finances",
    re: /(?:^|\s)(?:ال|لل|بال)?(?:قرض|قروض|ديون|دين\s+مالي|افلاس|رهن|بنك|تمويل|فوائد|ربا|راتب|راتبي|بطاقه\s+ائتمان|تداول|فوركس|اسهم|بورصه|كريبتو|بيتكوين|استثمار\s+مالي|ضريبه|ضرايب|حواله\s+ماليه|محفظه\s+استثماريه|راتب\s+شهري|تقاعد|مفلس)(?:\s|$)/u,
  },
  {
    topic: "legal",
    re: /(?:^|\s)(?:ال|لل|بال)?(?:محامي|محكمه|قضيه|دعوي|طلاق|حضانه|وراثه|سجن|شرطه|جريمه|غسيل\s+اموال|مخالفه\s+قانونيه|عقد\s+قضائي|تحقيق)(?:\s|$)/u,
  },
  {
    topic: "adult",
    re: /(?:^|\s)(?:ال|لل|بال)?(?:محتوي\s+للبالغين|للبالغين|مواعده|تعارف\s+جنسي|اباحي|كحول|خمر|مخدرات|سجاير\s+الكترونيه\s+نيكوتين)(?:\s|$)/u,
  },
  {
    topic: "personal_crisis",
    re: /(?:^|\s)(?:ال|لل|بال)?(?:وفاه|عزاء|انتحار|يائس|مكتئب|حزين\s+جدا|خسرت\s+كل\s+شي|حريق\s+بيتي|حادث\s+موت|فقر\s+شديد|بلا\s+ماوي)(?:\s|$)/u,
  },
];

const CATEGORY_PATTERNS: Array<{ category: GeneralInterestCategory; re: RegExp }> = [
  {
    category: "food",
    re: /(?:^|\s)(?:جايع|جوعان|جعان|جائع|ابي\s+اكل|بدي\s+اكل|اريد\s+اكل|مطعم|مطاعم|برجر|شاورما|بيتزا|كبسه|منسف|قهوه|كافيه|حلويات|غداء|عشاء|فطور|توصيل\s+طعام|وجبه|سوشي|مقلي|مشاوي|اكلات)(?:\s|$)/u,
  },
  {
    category: "sports",
    re: /(?:^|\s)(?:رياضه|رياضي|جيم|نادي|تمارين|كره\s+قدم|كورة|ملعب|حذاء\s+جري|جري|دراجه|دمبل|لياقه|مباراه|سباحه|تنس|حقيبه\s+رياضيه)(?:\s|$)/u,
  },
  {
    category: "electronics",
    re: /(?:^|\s)(?:ايفون|سامسونج|جوال|موبايل|تلفون|لابتوب|كمبيوتر|سماعات|تابلت|شاشه|كاميرا|بلايستيشن|شاحن|راوتر|ساعه\s+ذكيه|ايباد)(?:\s|$)/u,
  },
  {
    category: "fashion",
    re: /(?:^|\s)(?:ملابس|قميص|فستان|بنطلون|جاكيت|حذاء|جزمه|شنطه|حقيبه\s+يد|عبايه|تيشيرت|ازياء|بدله|ساعه\s+رجالي|نظاره\s+شمسيه)(?:\s|$)/u,
  },
  {
    category: "home",
    re: /(?:^|\s)(?:اثاث|كنبه|سرير|طاوله|كرسي|مطبخ|مكيف|ثلاجه|غساله|فرن|سجاد|ستاير|ديكور|غرفه\s+نوم|خلاط|مكنسه)(?:\s|$)/u,
  },
  {
    category: "automotive",
    re: /(?:^|\s)(?:سياره|سيارات|تويوتا|كامري|لكزس|هوندا|نيسان|بي\s+ام|مرسيدس|قطع\s+غيار|اطارات|بطاريه\s+سياره|زيت\s+محرك|مغسله\s+سيارات|دراجات\s+ناريه)(?:\s|$)/u,
  },
  {
    category: "beauty",
    re: /(?:^|\s)(?:عطر|عطور|مكياج|بشره|كريم|شامبو|سشوار|صالون|حلاقه|عنايه|مرطب|سيروم|فرشاه\s+شعر)(?:\s|$)/u,
  },
  {
    category: "travel",
    re: /(?:^|\s)(?:سفر|فندق|فنادق|طيران|تذكره\s+سفر|رحله|شاليه|منتجع|حجز\s+فندق|شنطه\s+سفر|سياحه)(?:\s|$)/u,
  },
  {
    category: "kids",
    re: /(?:^|\s)(?:اطفال|طفل|العاب\s+اطفال|عربه\s+اطفال|ملابس\s+اطفال|دراجه\s+اطفال|حفاظات|رضاعه|روضه|العاب\s+تعليميه)(?:\s|$)/u,
  },
  {
    category: "books",
    re: /(?:^|\s)(?:كتاب|كتب|روايه|مكتبه|قرطاسيه|دفتر|اقلام|جامعه|دراسه|دوره\s+تدريبيه|معجم)(?:\s|$)/u,
  },
];

export function detectSensitiveTopic(message: string): SensitiveTopic | null {
  const norm = normalizeArabicCommerce(message);
  if (!norm) return null;
  for (const { topic, re } of SENSITIVE_PATTERNS) {
    if (re.test(norm)) return topic;
  }
  return null;
}

export function inferGeneralInterest(message: string): {
  category?: GeneralInterestCategory;
  blockedBySensitiveTopic: boolean;
  sensitiveTopic?: SensitiveTopic;
} {
  const sensitive = detectSensitiveTopic(message);
  if (sensitive) {
    return { blockedBySensitiveTopic: true, sensitiveTopic: sensitive };
  }
  const norm = normalizeArabicCommerce(message);
  for (const { category, re } of CATEGORY_PATTERNS) {
    if (re.test(norm)) {
      return { category, blockedBySensitiveTopic: false };
    }
  }
  return { blockedBySensitiveTopic: false };
}

export function createInterestProfile(userId: string): UserInterestProfile {
  return { userId, entries: {} };
}

/**
 * Records ONLY the general category and numeric score — NEVER stores conversation text.
 * Sensitive messages leave the profile completely unchanged.
 */
export function recordInterestFromMessage(
  profile: UserInterestProfile,
  message: string,
  nowMs: number,
): UserInterestProfile {
  const inferred = inferGeneralInterest(message);
  if (inferred.blockedBySensitiveTopic || !inferred.category) {
    return profile;
  }
  const existing = profile.entries[inferred.category];
  if (existing?.disabled) {
    return profile;
  }
  return {
    userId: profile.userId,
    entries: {
      ...profile.entries,
      [inferred.category]: {
        category: inferred.category,
        score: (existing?.score ?? 0) + 1,
        updatedAt: nowMs,
        disabled: false,
      },
    },
  };
}

export function disableInterestCategory(
  profile: UserInterestProfile,
  category: GeneralInterestCategory,
  nowMs: number,
): UserInterestProfile {
  const existing = profile.entries[category];
  return {
    userId: profile.userId,
    entries: {
      ...profile.entries,
      [category]: {
        category,
        score: existing?.score ?? 0,
        updatedAt: nowMs,
        disabled: true,
      },
    },
  };
}

export function buildWhySentenceAr(category: GeneralInterestCategory): string {
  const label = CATEGORY_LABELS_AR[category];
  return `ترى هذا الإعلان لأن اهتماماتك العامة تشمل «${label}» ولا نحفظ نص محادثاتك.`;
}

export function matchInterestAd(
  profile: UserInterestProfile,
  message: string,
  candidates: InterestAdCandidate[],
): InterestAdMatchResult {
  const inferred = inferGeneralInterest(message);
  if (inferred.blockedBySensitiveTopic) {
    return {
      blockedBySensitiveTopic: true,
      sensitiveTopic: inferred.sensitiveTopic,
    };
  }

  // Prefer the current message's inferred category if not disabled; otherwise pick highest-scoring active profile category.
  let targetCategory: GeneralInterestCategory | undefined;
  if (inferred.category && !profile.entries[inferred.category]?.disabled) {
    targetCategory = inferred.category;
  } else if (!inferred.category) {
    const active = Object.values(profile.entries)
      .filter((e): e is NonNullable<typeof e> => Boolean(e) && !e.disabled)
      .sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
    targetCategory = active[0]?.category;
  }

  if (!targetCategory) {
    return { blockedBySensitiveTopic: false };
  }

  const eligible = candidates
    .filter((ad) => ad.category === targetCategory)
    .sort((a, b) => Number(Boolean(b.isNearby)) - Number(Boolean(a.isNearby)) || (a.distanceKm ?? 999) - (b.distanceKm ?? 999));

  const ad = eligible[0];
  if (!ad) {
    return { blockedBySensitiveTopic: false, inferredCategory: targetCategory };
  }

  const headlineAr =
    targetCategory === "food" && ad.isNearby
      ? "قد يعجبك هذا المطعم"
      : `قد يعجبك هذا العرض في ${CATEGORY_LABELS_AR[targetCategory]}`;

  return {
    blockedBySensitiveTopic: false,
    inferredCategory: targetCategory,
    ad,
    headlineAr,
    sponsoredLabelAr: "ممول",
    whyTextAr: buildWhySentenceAr(targetCategory),
    optOutCategory: targetCategory,
    optOutLabelAr: `إيقاف إعلانات ${CATEGORY_LABELS_AR[targetCategory]}`,
  };
}
