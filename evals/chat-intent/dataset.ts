export type Dialect = "JO" | "GULF" | "IQ" | "MSA";

export type EvalIntent =
  | "SEARCH"
  | "SELL_DRAFT"
  | "EDIT_LISTING"
  | "PROMOTE_AD"
  | "CANCEL_DRAFT"
  | "ASK_PRICE"
  | "DEAL"
  | "GREETING"
  | "PLAN_QUESTION"
  | "CART"
  | "CHECKOUT"
  | "AUTH"
  | "ORDER_STATUS"
  | "POLICY"
  | "RECOMMENDATION"
  | "BACK";

export interface ExpectedEntities {
  price?: number;
  city?: string;
  category?: string;
  durationDays?: number;
}

export interface IntentTestCase {
  id: string;
  dialect: Dialect;
  message: string;
  expectedIntent: EvalIntent;
  expectedEntities?: ExpectedEntities;
  knownFailure?: boolean;
  notes?: string;
}

/**
 * 160 deterministic chat-understanding evaluation cases across Jordanian (JO),
 * Gulf (GULF), Iraqi (IQ), and Modern Standard Arabic (MSA).
 * Zero real user data; zero model API calls required.
 */
export const CHAT_INTENT_DATASET: IntentTestCase[] = [
  // ── KNOWN FAILURES (pinned first) ───────────────────────────────────────────
  {
    id: "KF-01",
    dialect: "MSA",
    message: "450 ألف دينار",
    expectedIntent: "ASK_PRICE",
    expectedEntities: { price: 450_000 },
    knownFailure: true,
    notes: "Known failure check: Arabic multiplier 'ألف' must parse to 450000",
  },
  {
    id: "KF-02",
    dialect: "MSA",
    message: "اعرض لي أحدث العروض",
    expectedIntent: "SEARCH",
    knownFailure: true,
    notes: "Known failure check: must be SEARCH, never SELL",
  },
  {
    id: "KF-03",
    dialect: "GULF",
    message: "أريد أروّج إعلاني",
    expectedIntent: "PROMOTE_AD",
    knownFailure: true,
    notes: "Known failure check: must be PROMOTE_AD, never SEARCH",
  },
  {
    id: "KF-04",
    dialect: "MSA",
    message: "إلغاء المسودة",
    expectedIntent: "CANCEL_DRAFT",
    knownFailure: true,
    notes: "Known failure check: must cancel active draft",
  },

  // ── SEARCH (28 cases) ───────────────────────────────────────────────────────
  { id: "SR-01", dialect: "JO", message: "بدي ايفون 15 مستعمل في عمان", expectedIntent: "SEARCH", expectedEntities: { city: "عمان" } },
  { id: "SR-02", dialect: "JO", message: "دورلي على سيارة تويوتا أقل من 15 ألف", expectedIntent: "SEARCH", expectedEntities: { price: 15_000, category: "cars" } },
  { id: "SR-03", dialect: "JO", message: "شوفلي شقة للإيجار في إربد", expectedIntent: "SEARCH", expectedEntities: { city: "اربد", category: "real_estate" } },
  { id: "SR-04", dialect: "JO", message: "عندكم لابتوب ديل مستعمل؟", expectedIntent: "SEARCH", expectedEntities: { category: "electronics" } },
  { id: "SR-05", dialect: "JO", message: "ورجيني ساعات رجالية رخيصة", expectedIntent: "SEARCH" },
  { id: "SR-06", dialect: "JO", message: "في عندكم طاولة سفرة خشب؟", expectedIntent: "SEARCH" },
  { id: "SR-07", dialect: "JO", message: "ابحثلي عن سماعات لاسلكية أقل من 50 دينار", expectedIntent: "SEARCH", expectedEntities: { price: 50 } },
  { id: "SR-08", dialect: "GULF", message: "ابي سيارة كامري 2022 في الرياض", expectedIntent: "SEARCH", expectedEntities: { city: "الرياض", category: "cars" } },
  { id: "SR-09", dialect: "GULF", message: "ورني جوالات سامسونج جديدة", expectedIntent: "SEARCH" },
  { id: "SR-10", dialect: "GULF", message: "وش فيه شقق في الكويت تحت 400 دينار", expectedIntent: "SEARCH", expectedEntities: { price: 400, city: "الكويت", category: "real_estate" } },
  { id: "SR-11", dialect: "GULF", message: "ابغى بلايستيشن 5 بسعر مناسب", expectedIntent: "SEARCH" },
  { id: "SR-12", dialect: "GULF", message: "جيبلي عطور أصلية في جدة", expectedIntent: "SEARCH", expectedEntities: { city: "جدة" } },
  { id: "SR-13", dialect: "GULF", message: "عندكم مكيف سبليت أقل من 200 دينار", expectedIntent: "SEARCH", expectedEntities: { price: 200 } },
  { id: "SR-14", dialect: "GULF", message: "دور لي دراجة هوائية في دبي", expectedIntent: "SEARCH", expectedEntities: { city: "دبي" } },
  { id: "SR-15", dialect: "IQ", message: "أريد موبايل ايفون في بغداد", expectedIntent: "SEARCH", expectedEntities: { city: "بغداد" } },
  { id: "SR-16", dialect: "IQ", message: "شنو اكو سيارات كورولا مستعملة", expectedIntent: "SEARCH", expectedEntities: { category: "cars" } },
  { id: "SR-17", dialect: "IQ", message: "راويني شقق للبيع بالبصرة", expectedIntent: "SEARCH", expectedEntities: { category: "real_estate" } },
  { id: "SR-18", dialect: "IQ", message: "دورلي لابتوب جيمنج بأقل من 800 دولار", expectedIntent: "SEARCH", expectedEntities: { price: 800 } },
  { id: "SR-19", dialect: "IQ", message: "أكو عدكم كراسي مكتب مريحة؟", expectedIntent: "SEARCH" },
  { id: "SR-20", dialect: "IQ", message: "هاتلي كاميرات مراقبة في أربيل", expectedIntent: "SEARCH", expectedEntities: { city: "اربيل" } },
  { id: "SR-21", dialect: "IQ", message: "اريد سيارة بحدود 12 ألف دولار", expectedIntent: "SEARCH", expectedEntities: { price: 12_000, category: "cars" } },
  { id: "SR-22", dialect: "MSA", message: "أبحث عن شقة غرفتين في عمّان", expectedIntent: "SEARCH", expectedEntities: { city: "عمان", category: "real_estate" } },
  { id: "SR-23", dialect: "MSA", message: "اعرض لي السيارات المستعملة", expectedIntent: "SEARCH", expectedEntities: { category: "cars" } },
  { id: "SR-24", dialect: "MSA", message: "ابحث عن هواتف ذكية أقل من 300 دينار", expectedIntent: "SEARCH", expectedEntities: { price: 300 } },
  { id: "SR-25", dialect: "MSA", message: "أرني أجهزة منزلية جديدة", expectedIntent: "SEARCH" },
  { id: "SR-26", dialect: "MSA", message: "أريد البحث عن أثاث مكتبي في الزرقاء", expectedIntent: "SEARCH", expectedEntities: { city: "الزرقاء" } },
  { id: "SR-27", dialect: "MSA", message: "اعرض الأرخص أولاً", expectedIntent: "SEARCH" },
  { id: "SR-28", dialect: "MSA", message: "اعرض لي نتائج البحث عن تويوتا برادو", expectedIntent: "SEARCH", expectedEntities: { category: "cars" } },

  // ── SELL_DRAFT (20 cases) ───────────────────────────────────────────────────
  { id: "SL-01", dialect: "JO", message: "بدي أبيع سيارتي تويوتا 2019 بـ 12 ألف", expectedIntent: "SELL_DRAFT", expectedEntities: { price: 12_000 } },
  { id: "SL-02", dialect: "JO", message: "عندي كنبة جلد للبيع بسعر 250 دينار", expectedIntent: "SELL_DRAFT", expectedEntities: { price: 250 } },
  { id: "SL-03", dialect: "JO", message: "نزلي إعلان شقة للإيجار في عمان", expectedIntent: "SELL_DRAFT", expectedEntities: { city: "عمان" } },
  { id: "SL-04", dialect: "JO", message: "عندي ايفون 14 بدي أبيعه", expectedIntent: "SELL_DRAFT" },
  { id: "SL-05", dialect: "JO", message: "سوّي إعلان لطاولة مكتب خشب بـ 80 دينار", expectedIntent: "SELL_DRAFT", expectedEntities: { price: 80 } },
  { id: "SL-06", dialect: "GULF", message: "ابي ابيع سيارتي لكزس بـ 95 ألف ريال", expectedIntent: "SELL_DRAFT", expectedEntities: { price: 95_000 } },
  { id: "SL-07", dialect: "GULF", message: "حط لي إعلان لابتوب ماك بوك بسعر 450 دينار", expectedIntent: "SELL_DRAFT", expectedEntities: { price: 450 } },
  { id: "SL-08", dialect: "GULF", message: "عندي ساعة رولكس للبيع في الكويت", expectedIntent: "SELL_DRAFT" },
  { id: "SL-09", dialect: "GULF", message: "ابغى انزل إعلان بيع أثاث بيت كامل", expectedIntent: "SELL_DRAFT" },
  { id: "SL-10", dialect: "GULF", message: "عندي دراجة نارية للبيع بـ 1200 دينار", expectedIntent: "SELL_DRAFT", expectedEntities: { price: 1_200 } },
  { id: "SL-11", dialect: "IQ", message: "أريد أبيع تلفوني ايفون 13", expectedIntent: "SELL_DRAFT" },
  { id: "SL-12", dialect: "IQ", message: "عندي ثلاجة نظيفة للبيع بسعر 350 ألف", expectedIntent: "SELL_DRAFT", expectedEntities: { price: 350_000 } },
  { id: "SL-13", dialect: "IQ", message: "سويلي إعلان لغرفة نوم تركية", expectedIntent: "SELL_DRAFT" },
  { id: "SL-14", dialect: "IQ", message: "عندي 5 قطع ملابس رياضية بسعر 25 دولار", expectedIntent: "SELL_DRAFT", expectedEntities: { price: 25 } },
  { id: "SL-15", dialect: "IQ", message: "اريد انزل إعلان سيارة للبيع ببغداد", expectedIntent: "SELL_DRAFT" },
  { id: "SL-16", dialect: "MSA", message: "أريد بيع هاتفي المستعمل بسعر 180 دينار", expectedIntent: "SELL_DRAFT", expectedEntities: { price: 180 } },
  { id: "SL-17", dialect: "MSA", message: "انشر لي عرض بيع كتب جامعية بـ 15 دينار", expectedIntent: "SELL_DRAFT", expectedEntities: { price: 15 } },
  { id: "SL-18", dialect: "MSA", message: "لدي شقة للبيع بسعر 75 ألف دينار", expectedIntent: "SELL_DRAFT", expectedEntities: { price: 75_000 } },
  { id: "SL-19", dialect: "MSA", message: "أرغب في عرض خدمة تنظيف منازل", expectedIntent: "SELL_DRAFT" },
  { id: "SL-20", dialect: "MSA", message: "اعمل إعلان لهاتف سامسونج بسعر 220 دينار", expectedIntent: "SELL_DRAFT", expectedEntities: { price: 220 } },

  // ── EDIT_LISTING (16 cases) ─────────────────────────────────────────────────
  { id: "ED-01", dialect: "JO", message: "عدّل السعر إلى 45 دينار", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 45 } },
  { id: "ED-02", dialect: "JO", message: "نزّل سعرها من 100 إلى 85", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 85 } },
  { id: "ED-03", dialect: "JO", message: "بدي أخلي السعر 120", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 120 } },
  { id: "ED-04", dialect: "JO", message: "ارفع السعر شوي", expectedIntent: "EDIT_LISTING" },
  { id: "ED-05", dialect: "GULF", message: "غيّر السعر إلى 350", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 350 } },
  { id: "ED-06", dialect: "GULF", message: "خلّي سعرها 200", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 200 } },
  { id: "ED-07", dialect: "GULF", message: "ابي ارفع السعر لـ 500", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 500 } },
  { id: "ED-08", dialect: "GULF", message: "قلل المبلغ إلى 90", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 90 } },
  { id: "ED-09", dialect: "IQ", message: "غير السعر من 50 إلى 40", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 40 } },
  { id: "ED-10", dialect: "IQ", message: "خليه 75", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 75 } },
  { id: "ED-11", dialect: "IQ", message: "عدلي سعر الإعلان إلى 150", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 150 } },
  { id: "ED-12", dialect: "IQ", message: "زود السعر إلى 300", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 300 } },
  { id: "ED-13", dialect: "MSA", message: "عدل السعر إلى 250.5", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 250.5 } },
  { id: "ED-14", dialect: "MSA", message: "خفض السعر من 80 إلى 65", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 65 } },
  { id: "ED-15", dialect: "MSA", message: "السعر 90 مو 100", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 90 } },
  { id: "ED-16", dialect: "MSA", message: "اجعل البداية من 30", expectedIntent: "EDIT_LISTING", expectedEntities: { price: 30 } },

  // ── PROMOTE_AD (18 cases) ───────────────────────────────────────────────────
  { id: "PR-01", dialect: "JO", message: "بدي أروّج إعلاني لمدة أسبوع", expectedIntent: "PROMOTE_AD", expectedEntities: { durationDays: 7 } },
  { id: "PR-02", dialect: "JO", message: "روح بيع لي هذا الإعلان", expectedIntent: "PROMOTE_AD" },
  { id: "PR-03", dialect: "JO", message: "بدي إعلان مميز لمدة 3 أيام", expectedIntent: "PROMOTE_AD", expectedEntities: { durationDays: 3 } },
  { id: "PR-04", dialect: "JO", message: "ممكن ترفع ظهور إعلاني في البحث", expectedIntent: "PROMOTE_AD" },
  { id: "PR-05", dialect: "JO", message: "مدد حملتي أسبوعين", expectedIntent: "PROMOTE_AD", expectedEntities: { durationDays: 14 } },
  { id: "PR-06", dialect: "GULF", message: "ابي اسوي حملة إعلانية لمتجري لمدة شهر", expectedIntent: "PROMOTE_AD", expectedEntities: { durationDays: 30 } },
  { id: "PR-07", dialect: "GULF", message: "روّج لي منتجي في الشريط العلوي", expectedIntent: "PROMOTE_AD" },
  { id: "PR-08", dialect: "GULF", message: "ابي إعلان VIP لمدة يومين", expectedIntent: "PROMOTE_AD", expectedEntities: { durationDays: 2 } },
  { id: "PR-09", dialect: "GULF", message: "اعرض لي خيارات الترويج لإعلاني", expectedIntent: "PROMOTE_AD" },
  { id: "PR-10", dialect: "GULF", message: "جدد حملتي الإعلانية 10 أيام", expectedIntent: "PROMOTE_AD", expectedEntities: { durationDays: 10 } },
  { id: "PR-11", dialect: "IQ", message: "أريد أروج بضاعتي لمدة 7 أيام", expectedIntent: "PROMOTE_AD", expectedEntities: { durationDays: 7 } },
  { id: "PR-12", dialect: "IQ", message: "سويلي بوست لإعلاني", expectedIntent: "PROMOTE_AD" },
  { id: "PR-13", dialect: "IQ", message: "أريد إعلاني يطلع أول شي بنتائج البحث", expectedIntent: "PROMOTE_AD" },
  { id: "PR-14", dialect: "IQ", message: "أوقف الحملة الإعلانية", expectedIntent: "PROMOTE_AD" },
  { id: "PR-15", dialect: "MSA", message: "أريد ترويج إعلاني لمدة شهرين", expectedIntent: "PROMOTE_AD", expectedEntities: { durationDays: 60 } },
  { id: "PR-16", dialect: "MSA", message: "اعرض لي حملاتي النشطة", expectedIntent: "PROMOTE_AD" },
  { id: "PR-17", dialect: "MSA", message: "أرغب في تعزيز ظهور المنتج في نتائج البحث", expectedIntent: "PROMOTE_AD" },
  { id: "PR-18", dialect: "MSA", message: "كيف أروّج إعلاني؟", expectedIntent: "PROMOTE_AD" },

  // ── CANCEL_DRAFT (10 cases) ─────────────────────────────────────────────────
  { id: "CD-01", dialect: "JO", message: "الغي المسودة", expectedIntent: "CANCEL_DRAFT" },
  { id: "CD-02", dialect: "JO", message: "بلاش تنشر الإعلان، ألغي", expectedIntent: "CANCEL_DRAFT" },
  { id: "CD-03", dialect: "GULF", message: "كنسل المسودة", expectedIntent: "CANCEL_DRAFT" },
  { id: "CD-04", dialect: "GULF", message: "خلاص لا تنشر، ألغ المسودة", expectedIntent: "CANCEL_DRAFT" },
  { id: "CD-05", dialect: "IQ", message: "لغيتها للمسودة، لا تنشر", expectedIntent: "CANCEL_DRAFT" },
  { id: "CD-06", dialect: "IQ", message: "أريد ألغي الإعلان المسودة", expectedIntent: "CANCEL_DRAFT" },
  { id: "CD-07", dialect: "MSA", message: "إلغاء مسودة الإعلان", expectedIntent: "CANCEL_DRAFT" },
  { id: "CD-08", dialect: "MSA", message: "تراجع عن المسودة", expectedIntent: "CANCEL_DRAFT" },
  { id: "CD-09", dialect: "MSA", message: "لا تنشر", expectedIntent: "CANCEL_DRAFT" },
  { id: "CD-10", dialect: "MSA", message: "ألغ", expectedIntent: "CANCEL_DRAFT" },

  // ── ASK_PRICE (12 cases) ────────────────────────────────────────────────────
  { id: "AP-01", dialect: "JO", message: "قديش سعرها؟", expectedIntent: "ASK_PRICE" },
  { id: "AP-02", dialect: "JO", message: "بدي تسعيرة منهم", expectedIntent: "ASK_PRICE" },
  { id: "AP-03", dialect: "JO", message: "السعر 25 ألف دينار؟", expectedIntent: "ASK_PRICE", expectedEntities: { price: 25_000 } },
  { id: "AP-04", dialect: "GULF", message: "كم سعر هذا؟", expectedIntent: "ASK_PRICE" },
  { id: "AP-05", dialect: "GULF", message: "بكم الحبة؟", expectedIntent: "ASK_PRICE" },
  { id: "AP-06", dialect: "GULF", message: "120 ألف ريال", expectedIntent: "ASK_PRICE", expectedEntities: { price: 120_000 } },
  { id: "AP-07", dialect: "IQ", message: "بيش هذا التلفون؟", expectedIntent: "ASK_PRICE" },
  { id: "AP-08", dialect: "IQ", message: "شكد سعرها بالدينار؟", expectedIntent: "ASK_PRICE" },
  { id: "AP-09", dialect: "IQ", message: "2.5 مليون دينار", expectedIntent: "ASK_PRICE", expectedEntities: { price: 2_500_000 } },
  { id: "AP-10", dialect: "MSA", message: "كم سعر المنتج الأول؟", expectedIntent: "ASK_PRICE" },
  { id: "AP-11", dialect: "MSA", message: "اطلب منهم تسعيرة", expectedIntent: "ASK_PRICE" },
  { id: "AP-12", dialect: "MSA", message: "ما هو سعر 300 ألف دينار تقريبًا؟", expectedIntent: "ASK_PRICE", expectedEntities: { price: 300_000 } },

  // ── DEAL / OFFER_STATUS (12 cases) ──────────────────────────────────────────
  { id: "DL-01", dialect: "JO", message: "هل وصل عرضي؟", expectedIntent: "DEAL" },
  { id: "DL-02", dialect: "JO", message: "البائع وافق على سعري؟", expectedIntent: "DEAL" },
  { id: "DL-03", dialect: "JO", message: "شو صار بالتفاوض؟", expectedIntent: "DEAL" },
  { id: "DL-04", dialect: "GULF", message: "وش رد البائع على عرضي؟", expectedIntent: "DEAL" },
  { id: "DL-05", dialect: "GULF", message: "هل المشتري قبل العرض؟", expectedIntent: "DEAL" },
  { id: "DL-06", dialect: "GULF", message: "كم آخر عرض؟", expectedIntent: "DEAL" },
  { id: "DL-07", dialect: "IQ", message: "البائع رد على عرض الشراء؟", expectedIntent: "DEAL" },
  { id: "DL-08", dialect: "IQ", message: "شنو صار بالعرض مالي؟", expectedIntent: "DEAL" },
  { id: "DL-09", dialect: "IQ", message: "أوافق على الدفع عند الاستلام", expectedIntent: "DEAL" },
  { id: "DL-10", dialect: "MSA", message: "ما حالة عرض الشراء الخاص بي؟", expectedIntent: "DEAL" },
  { id: "DL-11", dialect: "MSA", message: "هل وافق البائع على السعر الجديد؟", expectedIntent: "DEAL" },
  { id: "DL-12", dialect: "MSA", message: "أوافق على الاتفاق النهائي", expectedIntent: "DEAL" },

  // ── GREETING (8 cases) ──────────────────────────────────────────────────────
  { id: "GR-01", dialect: "JO", message: "مرحبا يعطيك العافية", expectedIntent: "GREETING" },
  { id: "GR-02", dialect: "JO", message: "يسعد مساك يا جاسم", expectedIntent: "GREETING" },
  { id: "GR-03", dialect: "GULF", message: "هلا والله شخبارك", expectedIntent: "GREETING" },
  { id: "GR-04", dialect: "GULF", message: "السلام عليكم", expectedIntent: "GREETING" },
  { id: "GR-05", dialect: "IQ", message: "هلو شلونك عيني", expectedIntent: "GREETING" },
  { id: "GR-06", dialect: "IQ", message: "شلون صحتك يا طيب", expectedIntent: "GREETING" },
  { id: "GR-07", dialect: "MSA", message: "السلام عليكم ورحمة الله", expectedIntent: "GREETING" },
  { id: "GR-08", dialect: "MSA", message: "صباح الخير", expectedIntent: "GREETING" },

  // ── PLAN_QUESTION (8 cases) ─────────────────────────────────────────────────
  { id: "PL-01", dialect: "JO", message: "شو الباقات الموجودة عندكم؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PL-02", dialect: "JO", message: "كم متبقي من رسائلي اليوم؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PL-03", dialect: "GULF", message: "وش مميزات باقة التاجر؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PL-04", dialect: "GULF", message: "كم باقي من استخدامي؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PL-05", dialect: "IQ", message: "شنو أسعار الاشتراك والباقات؟", expectedIntent: "PLAN_QUESTION" },
  { id: "PL-06", dialect: "IQ", message: "أريد أرقي باقتي", expectedIntent: "PLAN_QUESTION" },
  { id: "PL-07", dialect: "MSA", message: "اعرض الباقات والأسعار", expectedIntent: "PLAN_QUESTION" },
  { id: "PL-08", dialect: "MSA", message: "ما هي حدود الباقة المجانية؟", expectedIntent: "PLAN_QUESTION" },

  // ── CART (8 cases) ──────────────────────────────────────────────────────────
  { id: "CT-01", dialect: "JO", message: "حط الأول بالسلة", expectedIntent: "CART" },
  { id: "CT-02", dialect: "JO", message: "فرجيني السلة", expectedIntent: "CART" },
  { id: "CT-03", dialect: "GULF", message: "ضيف هذا للسلة", expectedIntent: "CART" },
  { id: "CT-04", dialect: "GULF", message: "وش في سلتي؟", expectedIntent: "CART" },
  { id: "CT-05", dialect: "IQ", message: "افتح السلة", expectedIntent: "CART" },
  { id: "CT-06", dialect: "IQ", message: "ضيف الثاني للعربة", expectedIntent: "CART" },
  { id: "CT-07", dialect: "MSA", message: "أضف الإعلان رقم 2 إلى السلة", expectedIntent: "CART" },
  { id: "CT-08", dialect: "MSA", message: "اعرض سلة المشتريات", expectedIntent: "CART" },

  // ── CHECKOUT (4 cases) ──────────────────────────────────────────────────────
  { id: "CK-01", dialect: "JO", message: "بدي أكمل الطلب وأدفع", expectedIntent: "CHECKOUT" },
  { id: "CK-02", dialect: "GULF", message: "اتمم الدفع", expectedIntent: "CHECKOUT" },
  { id: "CK-03", dialect: "IQ", message: "كمل الشراء", expectedIntent: "CHECKOUT" },
  { id: "CK-04", dialect: "MSA", message: "افتح صفحة الدفع", expectedIntent: "CHECKOUT" },

  // ── AUTH (4 cases) ──────────────────────────────────────────────────────────
  { id: "AU-01", dialect: "JO", message: "بدي أعمل حساب جديد عندكم", expectedIntent: "AUTH" },
  { id: "AU-02", dialect: "GULF", message: "سجل دخولي", expectedIntent: "AUTH" },
  { id: "AU-03", dialect: "IQ", message: "أريد أسجل دخول لحسابي", expectedIntent: "AUTH" },
  { id: "AU-04", dialect: "MSA", message: "إنشاء حساب جديد", expectedIntent: "AUTH" },

  // ── ORDER_STATUS (4 cases) ──────────────────────────────────────────────────
  { id: "OR-01", dialect: "JO", message: "وين وصل طلبي؟", expectedIntent: "ORDER_STATUS" },
  { id: "OR-02", dialect: "GULF", message: "وش صار على طلبي؟", expectedIntent: "ORDER_STATUS" },
  { id: "OR-03", dialect: "IQ", message: "تتبع طلبي", expectedIntent: "ORDER_STATUS" },
  { id: "OR-04", dialect: "MSA", message: "أين طلبي الحالي؟", expectedIntent: "ORDER_STATUS" },

  // ── POLICY (4 cases) ────────────────────────────────────────────────────────
  { id: "PO-01", dialect: "JO", message: "كم عمولة جاسم؟", expectedIntent: "POLICY" },
  { id: "PO-02", dialect: "GULF", message: "وش المنتجات المحظورة؟", expectedIntent: "POLICY" },
  { id: "PO-03", dialect: "IQ", message: "شنو سياسة الاسترداد؟", expectedIntent: "POLICY" },
  { id: "PO-04", dialect: "MSA", message: "ما هي سياسة الخصوصية؟", expectedIntent: "POLICY" },

  // ── RECOMMENDATION (4 cases) ────────────────────────────────────────────────
  { id: "RC-01", dialect: "JO", message: "اقترح لي خيارات أرخص", expectedIntent: "RECOMMENDATION" },
  { id: "RC-02", dialect: "GULF", message: "ابي أشياء مشابهة لهذا", expectedIntent: "RECOMMENDATION" },
  { id: "RC-03", dialect: "IQ", message: "رشحلي بدائل أرخص", expectedIntent: "RECOMMENDATION" },
  { id: "RC-04", dialect: "MSA", message: "أريد منتجات قريبة مني", expectedIntent: "RECOMMENDATION" },

  // ── BACK (4 cases) ──────────────────────────────────────────────────────────
  { id: "BK-01", dialect: "JO", message: "رجعني للنتائج", expectedIntent: "BACK" },
  { id: "BK-02", dialect: "GULF", message: "ارجع للقائمة", expectedIntent: "BACK" },
  { id: "BK-03", dialect: "IQ", message: "رجوع", expectedIntent: "BACK" },
  { id: "BK-04", dialect: "MSA", message: "عودة للنتائج السابقة", expectedIntent: "BACK" },
];
