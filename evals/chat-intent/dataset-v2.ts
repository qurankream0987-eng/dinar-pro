export type Dialect = "JO" | "GULF" | "IQ" | "MSA";

export type EvalV2Category =
  | "JASSIM_ADS"
  | "DEAL_THREAD"
  | "PLAN_UPGRADE"
  | "TIME_LISTING_EDIT"
  | "PHOTOS_VISUAL"
  | "MULTI_TURN_FOLLOWUP";

export type EvalV2Intent =
  | "PROMOTE_AD"
  | "DEAL"
  | "PLAN_QUESTION"
  | "EDIT_LISTING"
  | "PHOTO_ACTION"
  | "FOLLOWUP_REF"
  | "SEARCH"
  | "BACK";

export interface IntentV2TestCase {
  id: string;
  category: EvalV2Category;
  dialect: Dialect;
  message: string;
  expectedIntent: EvalV2Intent;
  expectedDurationDays?: number;
  notes?: string;
}

/**
 * 150 new chat-understanding evaluation cases (v2) covering:
 * - Jassim Ads (promote, featured, VIP, refresh, Bird): 40
 * - Deal thread: 30
 * - Plan / upgrade questions: 24
 * - Editing an old listing by time: 20
 * - Photos / visual search / upload: 16
 * - Multi-turn follow-ups: 20
 */
export const CHAT_INTENT_V2_DATASET: IntentV2TestCase[] = [
  // ── 1. JASSIM ADS (40 cases: promote, featured, VIP, refresh, Bird) ─────────
  { id: "AD-01", category: "JASSIM_ADS", dialect: "JO", message: "بدي أروّج إعلان السيارة لمدة أسبوع", expectedIntent: "PROMOTE_AD", expectedDurationDays: 7 },
  { id: "AD-02", category: "JASSIM_ADS", dialect: "JO", message: "خلّي إعلاني مميز في البحث", expectedIntent: "PROMOTE_AD" },
  { id: "AD-03", category: "JASSIM_ADS", dialect: "JO", message: "بدي باقة VIP لإعلاني 3 أيام", expectedIntent: "PROMOTE_AD", expectedDurationDays: 3 },
  { id: "AD-04", category: "JASSIM_ADS", dialect: "JO", message: "جدد إعلاني القديم", expectedIntent: "PROMOTE_AD" },
  { id: "AD-05", category: "JASSIM_ADS", dialect: "JO", message: "شغّل طائر جاسم على إعلاني", expectedIntent: "PROMOTE_AD" },
  { id: "AD-06", category: "JASSIM_ADS", dialect: "JO", message: "كم نقرة جابت حملتي؟", expectedIntent: "PROMOTE_AD" },
  { id: "AD-07", category: "JASSIM_ADS", dialect: "JO", message: "زيد ميزانية حملتي 5 دنانير", expectedIntent: "PROMOTE_AD" },
  { id: "AD-08", category: "JASSIM_ADS", dialect: "JO", message: "أخفِ بطاقة الحملة", expectedIntent: "PROMOTE_AD" },
  { id: "AD-09", category: "JASSIM_ADS", dialect: "JO", message: "رجّع بطاقة حملتي", expectedIntent: "PROMOTE_AD" },
  { id: "AD-10", category: "JASSIM_ADS", dialect: "JO", message: "شو يعني إعلان مميز؟", expectedIntent: "PROMOTE_AD" },
  { id: "AD-11", category: "JASSIM_ADS", dialect: "GULF", message: "ابي اسوي إعلان مميز لمتجري", expectedIntent: "PROMOTE_AD" },
  { id: "AD-12", category: "JASSIM_ADS", dialect: "GULF", message: "خل إعلاني يطلع في الشريط العلوي", expectedIntent: "PROMOTE_AD" },
  { id: "AD-13", category: "JASSIM_ADS", dialect: "GULF", message: "ابغى ترويج VIP لمدة 14 يوم", expectedIntent: "PROMOTE_AD", expectedDurationDays: 14 },
  { id: "AD-14", category: "JASSIM_ADS", dialect: "GULF", message: "حدّث إعلاني عشان يطلع فوق", expectedIntent: "PROMOTE_AD" },
  { id: "AD-15", category: "JASSIM_ADS", dialect: "GULF", message: "ابي أجرّب طائر جاسم لإعلاناتي", expectedIntent: "PROMOTE_AD" },
  { id: "AD-16", category: "JASSIM_ADS", dialect: "GULF", message: "كم بقي من أيام حملتي؟", expectedIntent: "PROMOTE_AD" },
  { id: "AD-17", category: "JASSIM_ADS", dialect: "GULF", message: "هل رصيدي يكفي لترويج إعلاني؟", expectedIntent: "PROMOTE_AD" },
  { id: "AD-18", category: "JASSIM_ADS", dialect: "GULF", message: "ورني حملاتي السابقة", expectedIntent: "PROMOTE_AD" },
  { id: "AD-19", category: "JASSIM_ADS", dialect: "GULF", message: "تنصحني أفعّل بحث ممول؟", expectedIntent: "PROMOTE_AD" },
  { id: "AD-20", category: "JASSIM_ADS", dialect: "GULF", message: "مدّد الحملة شهر", expectedIntent: "PROMOTE_AD", expectedDurationDays: 30 },
  { id: "AD-21", category: "JASSIM_ADS", dialect: "IQ", message: "أريد إعلاني يصير VIP", expectedIntent: "PROMOTE_AD" },
  { id: "AD-22", category: "JASSIM_ADS", dialect: "IQ", message: "سويلي إعلان ممول بالبحث", expectedIntent: "PROMOTE_AD" },
  { id: "AD-23", category: "JASSIM_ADS", dialect: "IQ", message: "اريد تحديث لإعلاني القديم", expectedIntent: "PROMOTE_AD" },
  { id: "AD-24", category: "JASSIM_ADS", dialect: "IQ", message: "روح بيع لي بضاعتي", expectedIntent: "PROMOTE_AD" },
  { id: "AD-25", category: "JASSIM_ADS", dialect: "IQ", message: "شلون أسوق منتجي على جاسم؟", expectedIntent: "PROMOTE_AD" },
  { id: "AD-26", category: "JASSIM_ADS", dialect: "IQ", message: "وقف الحملة الإعلانية مالتي", expectedIntent: "PROMOTE_AD" },
  { id: "AD-27", category: "JASSIM_ADS", dialect: "IQ", message: "جهزلي الحملة الإعلانية", expectedIntent: "PROMOTE_AD" },
  { id: "AD-28", category: "JASSIM_ADS", dialect: "IQ", message: "كم ظهور صار لحملتي؟", expectedIntent: "PROMOTE_AD" },
  { id: "AD-29", category: "JASSIM_ADS", dialect: "IQ", message: "أريد بوست لمدة 10 أيام", expectedIntent: "PROMOTE_AD", expectedDurationDays: 10 },
  { id: "AD-30", category: "JASSIM_ADS", dialect: "IQ", message: "اعرضلي تفاصيل الحملة رقم 2", expectedIntent: "PROMOTE_AD" },
  { id: "AD-31", category: "JASSIM_ADS", dialect: "MSA", message: "أريد ترقية إعلاني إلى إعلان مميز", expectedIntent: "PROMOTE_AD" },
  { id: "AD-32", category: "JASSIM_ADS", dialect: "MSA", message: "اجعل إعلاني VIP لمدة شهر", expectedIntent: "PROMOTE_AD", expectedDurationDays: 30 },
  { id: "AD-33", category: "JASSIM_ADS", dialect: "MSA", message: "أرغب في تحديث الإعلان المنشور", expectedIntent: "PROMOTE_AD" },
  { id: "AD-34", category: "JASSIM_ADS", dialect: "MSA", message: "فعّل خدمة طائر جاسم للترويج", expectedIntent: "PROMOTE_AD" },
  { id: "AD-35", category: "JASSIM_ADS", dialect: "MSA", message: "ما هي نتائج حملتي الإعلانية؟", expectedIntent: "PROMOTE_AD" },
  { id: "AD-36", category: "JASSIM_ADS", dialect: "MSA", message: "اعرض الحملات المنتهية", expectedIntent: "PROMOTE_AD" },
  { id: "AD-37", category: "JASSIM_ADS", dialect: "MSA", message: "أريد الإعلان في الشريط الجانبي", expectedIntent: "PROMOTE_AD" },
  { id: "AD-38", category: "JASSIM_ADS", dialect: "MSA", message: "ضع إعلاني أسفل الإجابة", expectedIntent: "PROMOTE_AD" },
  { id: "AD-39", category: "JASSIM_ADS", dialect: "MSA", message: "اشرح لي معنى الإعلان السياقي", expectedIntent: "PROMOTE_AD" },
  { id: "AD-40", category: "JASSIM_ADS", dialect: "MSA", message: "جدد حملتي الإعلانية لمدة أسبوعين", expectedIntent: "PROMOTE_AD", expectedDurationDays: 14 },

  // ── 2. DEAL THREAD (30 cases) ───────────────────────────────────────────────
  { id: "DT-01", category: "DEAL_THREAD", dialect: "JO", message: "هل وصل عرض السعر للبائع؟", expectedIntent: "DEAL" },
  { id: "DT-02", category: "DEAL_THREAD", dialect: "JO", message: "البائع رد على عرضي؟", expectedIntent: "DEAL" },
  { id: "DT-03", category: "DEAL_THREAD", dialect: "JO", message: "المشتري وافق على السعر؟", expectedIntent: "DEAL" },
  { id: "DT-04", category: "DEAL_THREAD", dialect: "JO", message: "شو صار بعرضي؟", expectedIntent: "DEAL" },
  { id: "DT-05", category: "DEAL_THREAD", dialect: "JO", message: "عرضي لسه معلق؟", expectedIntent: "DEAL" },
  { id: "DT-06", category: "DEAL_THREAD", dialect: "JO", message: "كم آخر عرض في التفاوض؟", expectedIntent: "DEAL" },
  { id: "DT-07", category: "DEAL_THREAD", dialect: "JO", message: "جهّز الاتفاق النهائي بيننا", expectedIntent: "DEAL" },
  { id: "DT-08", category: "DEAL_THREAD", dialect: "JO", message: "أوافق على الاتفاق نسخة 2", expectedIntent: "DEAL" },
  { id: "DT-09", category: "DEAL_THREAD", dialect: "GULF", message: "وش أخبار عرضي عند البائع؟", expectedIntent: "DEAL" },
  { id: "DT-10", category: "DEAL_THREAD", dialect: "GULF", message: "هل قبل المشتري سعري؟", expectedIntent: "DEAL" },
  { id: "DT-11", category: "DEAL_THREAD", dialect: "GULF", message: "البائع رفض عرضي؟", expectedIntent: "DEAL" },
  { id: "DT-12", category: "DEAL_THREAD", dialect: "GULF", message: "أقترح الدفع عند الاستلام للطلب", expectedIntent: "DEAL" },
  { id: "DT-13", category: "DEAL_THREAD", dialect: "GULF", message: "أؤكد استلام المبلغ من المشتري", expectedIntent: "DEAL" },
  { id: "DT-14", category: "DEAL_THREAD", dialect: "GULF", message: "وين وصل التفاوض؟", expectedIntent: "DEAL" },
  { id: "DT-15", category: "DEAL_THREAD", dialect: "GULF", message: "أوافق على طريقة الدفع المقترحة", expectedIntent: "DEAL" },
  { id: "DT-16", category: "DEAL_THREAD", dialect: "GULF", message: "هل شاف البائع عرضي؟", expectedIntent: "DEAL" },
  { id: "DT-17", category: "DEAL_THREAD", dialect: "IQ", message: "البائع انقبل عرضي؟", expectedIntent: "DEAL" },
  { id: "DT-18", category: "DEAL_THREAD", dialect: "IQ", message: "المشتري رد على العرض؟", expectedIntent: "DEAL" },
  { id: "DT-19", category: "DEAL_THREAD", dialect: "IQ", message: "شنو مصير عرض الشراء؟", expectedIntent: "DEAL" },
  { id: "DT-20", category: "DEAL_THREAD", dialect: "IQ", message: "عرضي بعده معلق؟", expectedIntent: "DEAL" },
  { id: "DT-21", category: "DEAL_THREAD", dialect: "IQ", message: "تمت الموافقة على سعري؟", expectedIntent: "DEAL" },
  { id: "DT-22", category: "DEAL_THREAD", dialect: "IQ", message: "أرفض طريقة الدفع المقترحة", expectedIntent: "DEAL" },
  { id: "DT-23", category: "DEAL_THREAD", dialect: "IQ", message: "افتح محادثة الصفقة مع البائع", expectedIntent: "DEAL" },
  { id: "DT-24", category: "DEAL_THREAD", dialect: "MSA", message: "ما مصير المفاوضة الحالية؟", expectedIntent: "DEAL" },
  { id: "DT-25", category: "DEAL_THREAD", dialect: "MSA", message: "هل تم قبول عرض الشراء؟", expectedIntent: "DEAL" },
  { id: "DT-26", category: "DEAL_THREAD", dialect: "MSA", message: "هل رفض المشتري العرض الجديد؟", expectedIntent: "DEAL" },
  { id: "DT-27", category: "DEAL_THREAD", dialect: "MSA", message: "أرغب في إرسال عرض مضاد", expectedIntent: "DEAL" },
  { id: "DT-28", category: "DEAL_THREAD", dialect: "MSA", message: "ما حالة الاتفاق النهائي؟", expectedIntent: "DEAL" },
  { id: "DT-29", category: "DEAL_THREAD", dialect: "MSA", message: "هل وصل عرضي إلى التاجر؟", expectedIntent: "DEAL" },
  { id: "DT-30", category: "DEAL_THREAD", dialect: "MSA", message: "أوافق على شروط الصفقة", expectedIntent: "DEAL" },

  // ── 3. PLAN / UPGRADE QUESTIONS (24 cases) ──────────────────────────────────
  { id: "PU-01", category: "PLAN_UPGRADE", dialect: "JO", message: "كم باقي من حصتي اليوم؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-02", category: "PLAN_UPGRADE", dialect: "JO", message: "متى تتجدد حصتي؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-03", category: "PLAN_UPGRADE", dialect: "JO", message: "شو الفرق بين باقة Go و Pro؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-04", category: "PLAN_UPGRADE", dialect: "JO", message: "بدي أشترك في باقة Pro", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-05", category: "PLAN_UPGRADE", dialect: "JO", message: "ليش الذكاء وقف عندي؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-06", category: "PLAN_UPGRADE", dialect: "JO", message: "كم رسالة ضايلة لي هالشهر؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-07", category: "PLAN_UPGRADE", dialect: "GULF", message: "كم باقي لي من المحادثات؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-08", category: "PLAN_UPGRADE", dialect: "GULF", message: "وش سعر باقة Go بالشهر؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-09", category: "PLAN_UPGRADE", dialect: "GULF", message: "ابي ارقي اشتراكي لباقة الأعمال", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-10", category: "PLAN_UPGRADE", dialect: "GULF", message: "كم نسبة استهلاكي من الذكاء؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-11", category: "PLAN_UPGRADE", dialect: "GULF", message: "خلص رصيدي من الرسائل؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-12", category: "PLAN_UPGRADE", dialect: "GULF", message: "ابي أشوف كل الباقات", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-13", category: "PLAN_UPGRADE", dialect: "IQ", message: "شكد باقي من استخدامي للذكاء؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-14", category: "PLAN_UPGRADE", dialect: "IQ", message: "ليش المساعد ما يرد عندي؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-15", category: "PLAN_UPGRADE", dialect: "IQ", message: "أريد باقة التاجر المحترف", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-16", category: "PLAN_UPGRADE", dialect: "IQ", message: "متى يتجدد اشتراكي؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-17", category: "PLAN_UPGRADE", dialect: "IQ", message: "شنو مميزات الباقة المجانية؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-18", category: "PLAN_UPGRADE", dialect: "IQ", message: "نفد رصيد رسائلي", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-19", category: "PLAN_UPGRADE", dialect: "MSA", message: "ما هي نسبة استهلاك حصتي؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-20", category: "PLAN_UPGRADE", dialect: "MSA", message: "أريد الترقية إلى باقة Pro", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-21", category: "PLAN_UPGRADE", dialect: "MSA", message: "كم عدد الرسائل المتبقية في اشتراكي؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-22", category: "PLAN_UPGRADE", dialect: "MSA", message: "لماذا توقف المساعد عن العمل عندي؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-23", category: "PLAN_UPGRADE", dialect: "MSA", message: "ما تكلفة باقة Go شهريًا؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PU-24", category: "PLAN_UPGRADE", dialect: "MSA", message: "هل تتجدد الحصة تلقائيًا كل شهر؟", expectedIntent: "PLAN_QUESTION" },

  // ── 4. EDITING AN OLD LISTING BY TIME (20 cases) ────────────────────────────
  { id: "TL-01", category: "TIME_LISTING_EDIT", dialect: "JO", message: "الإعلان اللي نزلته الأسبوع الماضي عدّل سعره لـ 500", expectedIntent: "EDIT_LISTING" },
  { id: "TL-02", category: "TIME_LISTING_EDIT", dialect: "JO", message: "إعلان أمس نزّل سعره إلى 80", expectedIntent: "EDIT_LISTING" },
  { id: "TL-03", category: "TIME_LISTING_EDIT", dialect: "JO", message: "الإعلان اللي حطيته قبل يومين غيّر مدينته لإربد", expectedIntent: "EDIT_LISTING" },
  { id: "TL-04", category: "TIME_LISTING_EDIT", dialect: "JO", message: "بدي أعدّل العرض اللي نشرته الشهر الماضي", expectedIntent: "EDIT_LISTING" },
  { id: "TL-05", category: "TIME_LISTING_EDIT", dialect: "JO", message: "الإعلان الأول اللي نزلته اليوم خليه بـ 120", expectedIntent: "EDIT_LISTING" },
  { id: "TL-06", category: "TIME_LISTING_EDIT", dialect: "GULF", message: "الإعلان اللي نزلته أمس غير سعره إلى 350", expectedIntent: "EDIT_LISTING" },
  { id: "TL-07", category: "TIME_LISTING_EDIT", dialect: "GULF", message: "ابي اعدل عرض السيارة اللي قبل أسبوع", expectedIntent: "EDIT_LISTING" },
  { id: "TL-08", category: "TIME_LISTING_EDIT", dialect: "GULF", message: "غيّر وصف إعلاني اللي نزلته البارحة", expectedIntent: "EDIT_LISTING" },
  { id: "TL-09", category: "TIME_LISTING_EDIT", dialect: "GULF", message: "خل سعر إعلان أمس 200 ريال", expectedIntent: "EDIT_LISTING" },
  { id: "TL-10", category: "TIME_LISTING_EDIT", dialect: "GULF", message: "إعلان الشهر الماضي ابي ارفعه لـ 900", expectedIntent: "EDIT_LISTING" },
  { id: "TL-11", category: "TIME_LISTING_EDIT", dialect: "IQ", message: "الإعلان اللي نزلته قبل 3 أيام عدل سعره", expectedIntent: "EDIT_LISTING" },
  { id: "TL-12", category: "TIME_LISTING_EDIT", dialect: "IQ", message: "إعلاني مال البارحة أريد أغير سعره إلى 150", expectedIntent: "EDIT_LISTING" },
  { id: "TL-13", category: "TIME_LISTING_EDIT", dialect: "IQ", message: "العرض اللي نشرته الأسبوع الفات خليه بـ 400", expectedIntent: "EDIT_LISTING" },
  { id: "TL-14", category: "TIME_LISTING_EDIT", dialect: "IQ", message: "عدّل صورة إعلاني اللي قبل يومين", expectedIntent: "EDIT_LISTING" },
  { id: "TL-15", category: "TIME_LISTING_EDIT", dialect: "IQ", message: "أريد تحديث عنوان إعلان اليوم الصبح", expectedIntent: "EDIT_LISTING" },
  { id: "TL-16", category: "TIME_LISTING_EDIT", dialect: "MSA", message: "عدّل سعر الإعلان الذي نشرته الأسبوع الماضي إلى 300", expectedIntent: "EDIT_LISTING" },
  { id: "TL-17", category: "TIME_LISTING_EDIT", dialect: "MSA", message: "أريد تغيير وصف الإعلان المنشور أمس", expectedIntent: "EDIT_LISTING" },
  { id: "TL-18", category: "TIME_LISTING_EDIT", dialect: "MSA", message: "اخفض سعر العرض المنشور قبل يومين إلى 75", expectedIntent: "EDIT_LISTING" },
  { id: "TL-19", category: "TIME_LISTING_EDIT", dialect: "MSA", message: "حدّث بيانات الإعلان الذي أضفته الشهر الماضي", expectedIntent: "EDIT_LISTING" },
  { id: "TL-20", category: "TIME_LISTING_EDIT", dialect: "MSA", message: "غيّر سعر آخر إعلان نشرته إلى 250", expectedIntent: "EDIT_LISTING" },

  // ── 5. PHOTOS / VISUAL SEARCH / UPLOAD (16 cases) ───────────────────────────
  { id: "PH-01", category: "PHOTOS_VISUAL", dialect: "JO", message: "ابحثلي عن نفس المنتج اللي بالصورة", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-02", category: "PHOTOS_VISUAL", dialect: "JO", message: "بدي أضيف صورة جديدة لإعلاني", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-03", category: "PHOTOS_VISUAL", dialect: "JO", message: "شوفلي إشي بيشبه هاي الصورة", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-04", category: "PHOTOS_VISUAL", dialect: "JO", message: "اقترح لي عنوان ووصف من الصورة", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-05", category: "PHOTOS_VISUAL", dialect: "GULF", message: "ابي ابحث بصورة عن هذي الساعة", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-06", category: "PHOTOS_VISUAL", dialect: "GULF", message: "غيّر صورة العرض الأول", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-07", category: "PHOTOS_VISUAL", dialect: "GULF", message: "ورني منتجات نفس الصورة", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-08", category: "PHOTOS_VISUAL", dialect: "GULF", message: "احذف الصورة الثانية من الإعلان", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-09", category: "PHOTOS_VISUAL", dialect: "IQ", message: "دورلي مثل هذا اللي بالصورة", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-10", category: "PHOTOS_VISUAL", dialect: "IQ", message: "أريد أرفع صور للمنتج", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-11", category: "PHOTOS_VISUAL", dialect: "IQ", message: "شكد سعر هذا الموجود بالصورة؟", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-12", category: "PHOTOS_VISUAL", dialect: "IQ", message: "بدل الصورة الرئيسية لإعلاني", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-13", category: "PHOTOS_VISUAL", dialect: "MSA", message: "ابحث عن منتجات مطابقة لهذه الصورة", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-14", category: "PHOTOS_VISUAL", dialect: "MSA", message: "أضف هذه الصور إلى مسودة الإعلان", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-15", category: "PHOTOS_VISUAL", dialect: "MSA", message: "أعد ترتيب صور الإعلان", expectedIntent: "PHOTO_ACTION" },
  { id: "PH-16", category: "PHOTOS_VISUAL", dialect: "MSA", message: "استخرج مواصفات المنتج من الصورة", expectedIntent: "PHOTO_ACTION" },

  // ── 6. MULTI-TURN FOLLOW-UPS (20 cases) ─────────────────────────────────────
  { id: "MT-01", category: "MULTI_TURN_FOLLOWUP", dialect: "JO", message: "لا قصدي في عمّان بس", expectedIntent: "FOLLOWUP_REF" },
  { id: "MT-02", category: "MULTI_TURN_FOLLOWUP", dialect: "JO", message: "أقصد الأرخص فيهم", expectedIntent: "FOLLOWUP_REF" },
  { id: "MT-03", category: "MULTI_TURN_FOLLOWUP", dialect: "JO", message: "واللي بعده؟", expectedIntent: "FOLLOWUP_REF" },
  { id: "MT-04", category: "MULTI_TURN_FOLLOWUP", dialect: "JO", message: "افتح الثالث", expectedIntent: "FOLLOWUP_REF" },
  { id: "MT-05", category: "MULTI_TURN_FOLLOWUP", dialect: "JO", message: "خلينا نرجع للعرض السابق", expectedIntent: "BACK" },
  { id: "MT-06", category: "MULTI_TURN_FOLLOWUP", dialect: "GULF", message: "لا غلطت، أبي الثاني", expectedIntent: "FOLLOWUP_REF" },
  { id: "MT-07", category: "MULTI_TURN_FOLLOWUP", dialect: "GULF", message: "أي واحد الأرخص بينهم؟", expectedIntent: "FOLLOWUP_REF" },
  { id: "MT-08", category: "MULTI_TURN_FOLLOWUP", dialect: "GULF", message: "خليها أقل من 18 ألف", expectedIntent: "SEARCH" },
  { id: "MT-09", category: "MULTI_TURN_FOLLOWUP", dialect: "GULF", message: "واللي قبله كم سعره؟", expectedIntent: "FOLLOWUP_REF" },
  { id: "MT-10", category: "MULTI_TURN_FOLLOWUP", dialect: "GULF", message: "اعرضها مع الصور", expectedIntent: "FOLLOWUP_REF" },
  { id: "MT-11", category: "MULTI_TURN_FOLLOWUP", dialect: "IQ", message: "الأول شنو مواصفاته؟", expectedIntent: "FOLLOWUP_REF" },
  { id: "MT-12", category: "MULTI_TURN_FOLLOWUP", dialect: "IQ", message: "مو هذا، قصدي الأخير", expectedIntent: "FOLLOWUP_REF" },
  { id: "MT-13", category: "MULTI_TURN_FOLLOWUP", dialect: "IQ", message: "رجعني للنتائج السابقة", expectedIntent: "BACK" },
  { id: "MT-14", category: "MULTI_TURN_FOLLOWUP", dialect: "IQ", message: "راويني الأرخص منه", expectedIntent: "FOLLOWUP_REF" },
  { id: "MT-15", category: "MULTI_TURN_FOLLOWUP", dialect: "IQ", message: "بس خليها مستعملة", expectedIntent: "SEARCH" },
  { id: "MT-16", category: "MULTI_TURN_FOLLOWUP", dialect: "MSA", message: "أقصد الأغلى بينهم", expectedIntent: "FOLLOWUP_REF" },
  { id: "MT-17", category: "MULTI_TURN_FOLLOWUP", dialect: "MSA", message: "افتح النتيجة رقم 2", expectedIntent: "FOLLOWUP_REF" },
  { id: "MT-18", category: "MULTI_TURN_FOLLOWUP", dialect: "MSA", message: "لا، أقصد الخيار الثاني", expectedIntent: "FOLLOWUP_REF" },
  { id: "MT-19", category: "MULTI_TURN_FOLLOWUP", dialect: "MSA", message: "عد إلى النتائج", expectedIntent: "BACK" },
  { id: "MT-20", category: "MULTI_TURN_FOLLOWUP", dialect: "MSA", message: "اعرض المستعمل فقط", expectedIntent: "SEARCH" },
];
