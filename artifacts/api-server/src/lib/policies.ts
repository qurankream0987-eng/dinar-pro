import { PLATFORM_FEE_BASIS_POINTS } from "./market-pricing";

/**
 * Versioned marketplace policy registry.
 *
 * Content is product wording, not legal advice. Every document carries
 * legalReviewStatus=PENDING_LEGAL_APPROVAL until launch-country counsel signs
 * off; publishing a new version means adding a new entry with a later
 * effectiveDate (old versions stay so recorded acceptances remain meaningful).
 */
export type PolicySection = { heading: string; body: string };
export type PolicyDocument = {
  key: string;
  version: string;
  effectiveDate: string;
  titleAr: string;
  titleEn: string;
  summaryAr: string;
  legalReviewStatus: "PENDING_LEGAL_APPROVAL" | "APPROVED";
  requiresAcceptance: boolean;
  sections: PolicySection[];
};

const feePercent = () =>
  (PLATFORM_FEE_BASIS_POINTS / 100).toLocaleString("en", {
    maximumFractionDigits: 2,
  });

/**
 * Retention decisions for account deletion. Periods are deliberately not
 * asserted: each requires launch-country legal review before public launch.
 */
export const DATA_RETENTION_POLICY = [
  {
    record: "orders, order items, order messages",
    handling: "RETAINED",
    reason: "Counterparty and dispute history must stay consistent.",
    period: "REQUIRES_LAUNCH_COUNTRY_REVIEW",
  },
  {
    record: "commission snapshots and seller dues",
    handling: "RETAINED",
    reason: "Accounting records for completed commerce.",
    period: "REQUIRES_LAUNCH_COUNTRY_REVIEW",
  },
  {
    record: "disputes, reports, moderation audit",
    handling: "RETAINED",
    reason: "Security, fraud-prevention and accountability records.",
    period: "REQUIRES_LAUNCH_COUNTRY_REVIEW",
  },
  {
    record: "profile name, phone, verified email, private location, avatar, password",
    handling: "ANONYMIZED_ON_DELETION",
    reason: "Not required once the account is closed.",
    period: "IMMEDIATE",
  },
  {
    record: "AI conversations, carts, sessions",
    handling: "DELETED_ON_DELETION",
    reason: "Not transaction records.",
    period: "IMMEDIATE",
  },
  {
    record: "PDF catalog imports (uploaded file, extracted products, review state)",
    handling: "DELETED_ON_DELETION",
    reason: "Working copies for the merchant's review; approved products live on as listings. An untouched review expires after 7 days and working files are removed 7 days after the import ends.",
    period: "IMMEDIATE",
  },
  {
    record: "Jassim Bird play (rounds shown, typed answers, prizes, phone numbers shared with an advertiser)",
    handling: "ANONYMIZED_ON_DELETION",
    reason: "A shared phone number is erased on deletion, withdrawal, collection or expiry; typed answers are emptied and open rounds end. Prize and campaign rows stay so the advertiser's stock and counts stay consistent; an advertiser's live campaigns end.",
    period: "IMMEDIATE",
  },
  {
    record: "active listings",
    handling: "ARCHIVED_ON_DELETION",
    reason: "Removed from discovery; rows kept because orders may reference them.",
    period: "REQUIRES_LAUNCH_COUNTRY_REVIEW",
  },
] as const;

function documents(): PolicyDocument[] {
  const pending = "PENDING_LEGAL_APPROVAL" as const;
  const effectiveDate = "2026-10-02";
  return [
    {
      key: "terms",
      version: "2026-10-02",
      effectiveDate,
      titleAr: "شروط الاستخدام",
      titleEn: "Terms of Use",
      summaryAr: "القواعد العامة لاستخدام جاسم كسوق مفتوح بين البائعين والمشترين.",
      legalReviewStatus: pending,
      requiresAcceptance: true,
      sections: [
        {
          heading: "دور جاسم",
          body: "جاسم منصة تجمع البائعين والمشترين في كل سوق. البائع مسؤول عن عرضه ودقته وتسليمه، والمشتري مسؤول عن مراجعة العرض قبل الطلب.",
        },
        {
          heading: "الحساب",
          body: "أنت مسؤول عن سرية كلمة المرور وعن النشاط الذي يتم من حسابك. يجوز لإدارة السوق تقييد الحساب أو إيقافه عند مخالفة القواعد.",
        },
        {
          heading: "الطلبات والدفع",
          body: "يُنشأ طلب منفصل لكل بائع. في النسخة الحالية يتم الدفع مباشرة بين المشتري والبائع، ولا يجمع جاسم المبلغ أو يحوله، ولا يُعد إنشاء الطلب إثبات دفع.",
        },
        {
          heading: "المحتوى والسلوك",
          body: "يجب أن تلتزم العروض والرسائل بقواعد السوق وقائمة المنتجات المحظورة. يمكن لأي مستخدم الإبلاغ عن مخالفة.",
        },
        {
          heading: "بانتظار المراجعة القانونية",
          body: "هذه الصياغة نسخة منتج قبل المراجعة القانونية لدولة الإطلاق، وقد تتغير قبل الإطلاق العام.",
        },
      ],
    },
    {
      // The owner's approved wording (docs/roadmap/PRIVACY-DRAFT.md). Counsel has not signed it off yet.
      // The contact address and number are added when shown (withPrivacyContact): this repository is public.
      key: "privacy",
      version: "2026-12-24",
      effectiveDate: "2026-12-24",
      titleAr: "سياسة الخصوصية",
      titleEn: "Privacy Policy",
      summaryAr: "ما البيانات التي نحفظها، ولماذا، ومع من نشاركها، وكيف تطلع عليها أو تحذفها.",
      legalReviewStatus: pending,
      requiresAcceptance: true,
      sections: [
        {
          heading: "من نحن",
          body: "JassimAI (جاسم) مساعد ذكي بالعربية للمحادثة وللبيع والشراء، على موقع jassimai.com وتطبيقه. المسؤول عن بياناتك هو Jassim Ghalia، المملكة الأردنية الهاشمية.",
        },
        {
          heading: "بيانات الحساب",
          body: "نحفظ رقم هاتفك بعد التحقق منه، والاسم الذي تختاره، ومدينتك ومنطقتك إن أضفتهما، وكلمة المرور بصيغة غير قابلة للاسترجاع. رقمك ومدينتك ومنطقتك في الملف الشخصي خاصة ولا تظهر في العروض العامة. البريد اختياري ولا يُحفظ إلا بعد توثيقه.",
        },
        {
          heading: "تسجيل الدخول بحساب Google",
          body: "نطلب الهوية الأساسية فقط: المعرّف والبريد والملف العام. لا نطلب الوصول إلى رسائلك أو ملفاتك، ولا نستخدم بيانات Google للإعلانات، ولا نرسل بريدك أو معرّفك في Google إلى مزودي نماذج الذكاء الاصطناعي.",
        },
        {
          heading: "محادثات الذكاء الاصطناعي",
          body: "نحفظ رسائلك وردود جاسم لتتابعها وليفهم السياق. لتوليد الرد يُرسل نص رسالتك وجزء محدود من المحادثة إلى مزوّد نموذج ذكاء اصطناعي. وعند البحث في الإنترنت تُرسل كلمات البحث إلى مزوّد بحث. التذكّر بين المحادثات المختلفة مطفأ حتى تشغّله بنفسك. لا تكتب بيانات حساسة، مثل بياناتك الصحية أو المالية.",
        },
        {
          heading: "الصوت",
          body: "استخدام الصوت اختياري، ويمكنك الكتابة دائمًا. لا يعمل الميكروفون إلا إذا ضغطت زره وسمحت به. قبل أول رسالة صوتية أو مكالمة نطلب موافقة مستقلة ونحفظها مع وقتها في حسابك، ومن دونها لا نرسل صوتك إلى أي مزوّد. تسحبها متى شئت من صفحة حسابك.\n• الرسالة الصوتية تُرسل إلى مزوّد تحويل الصوت إلى نص (Groq أو Deepgram)، ويُحفظ نصها في المحادثة مثل أي رسالة.\n• المكالمة المباشرة تنقل صوتك عبر LiveKit إلى Google (Gemini) ليفهمك ويرد عليك بالصوت، أو إلى Deepgram لتحويله إلى نص. لا نسجّل صوت المكالمة، ويُحفظ نصها في محادثتك.\n• نص رد جاسم المكتوب يُرسل إلى ElevenLabs ليُقرأ لك. قد يحتوي الرد على معلومات ذكرتها في المحادثة. لا نرسل صوتك إلى ElevenLabs.\n• لا نستخدم صوتك للتعرف على هويتك ولا ننشئ منه بصمة صوتية، ونطلب من Deepgram ألا يستخدمه لتحسين نماذجه.",
        },
        {
          heading: "الصور والفيديو",
          body: "صورة البحث خاصة بك، تُحلَّل لإيجاد منتجات مشابهة، وتُحذف بعد نحو 24 ساعة. وعندما ترسل صورة منتج لتبيعه، تُرسل إلى مزوّد نموذج الذكاء الاصطناعي ليقترح لك تفاصيل البطاقة، ولا يُنشر شيء قبل تأكيدك. فيديو المحادثة خاص بك ولا يُرسل إلى مزودي الذكاء الاصطناعي، ومدة حفظه 7 أيام. صور العروض عامة بعد نشرها.",
        },
        {
          heading: "الموقع",
          body: "نحتاج منطقتك التقريبية لإنشاء الحساب: تشارك موقعك أو تختار منطقتك من قائمة. في بلد لا تتوفر له قائمة مناطق، يكتمل التسجيل من دونها إن لم يعطِ جهازك موقعه. لا نقرأ موقع جهازك إلا إذا ضغطت زر المشاركة ووافقت، ثم سمح به متصفحك.\n• نحفظ موقعًا تقريبيًا واحدًا بدقة نحو كيلومتر، واسم المنطقة والمدينة. لا نحفظ الموقع الدقيق، ولا نتتبعك، ولا نحفظ سجلًا لتنقلك. التحديث يستبدل الموقع السابق.\n• نستخدمه لملء منطقتك في بطاقة البيع، واقتراح الأقرب إليك من أماكن وسائقين، وترتيب السائقين حسب قربهم. لا نستخدمه للإعلانات.\n• لا يرى المستخدمون الآخرون موقعك المحفوظ. تظهر المنطقة العامة في عرضك فقط إذا نشرته وهي مكتوبة فيه، وتستطيع تغييرها قبل النشر.\n• اسم منطقتك، لا إحداثياتك، قد يُرسل إلى مزوّد نموذج الذكاء الاصطناعي ليجيبك، وإلى مزوّد البحث أو نشاط توصيل تطلب منه إذا كان جزءًا من طلبك.\n• نحفظ موافقتك مع وقتها. تسحبها متى شئت من صفحة حسابك أو بقولك «احذف موقعي»، فنحذف الموقع فورًا. ويُحذف أيضًا عند حذف حسابك.\n• مشاركة نقطة التسليم داخل طلب، أو موقع السائق أثناء توصيل جارٍ، موافقة منفصلة في كل مرة ولطرف الطلب فقط.",
        },
        {
          heading: "السائقون وشركات التوصيل",
          body: "إذا سجّلت سائقًا أو شركة توصيل نحفظ نوع المركبة أو اسم الشركة ومدينة العمل. بعد اعتماد الإدارة وبموافقتك يظهر اسمك ومدينة عملك ورقم هاتفك للمشترين المسجّلين. توقف ظهورك متى شئت.",
        },
        {
          heading: "العروض والطلبات",
          body: "يظهر في العرض: اسمه ووصفه وصوره وسعره والمدينة والمنطقة العامة واسم البائع وصورته. رقم التواصل لا يظهر إلا إذا أضفته بنفسك. تعليمات التسليم يراها طرفا الطلب، وتراها الإدارة عند معالجة نزاع. لا يحتفظ JassimAI بأموالك ولا يرى بيانات بطاقتك؛ الدفع عند المتجر.",
        },
        {
          heading: "الإعلانات حسب اهتمامك",
          body: "مطفأة حتى تشغّلها. إذا شغّلتها نحفظ اهتمامات عامة مثل «إلكترونيات»، لا نص رسائلك، ولا نحفظ مواضيع حساسة. نحذف ما لم يتكرر خلال 90 يومًا، ونحذفها كلها فور إيقافك لها.",
        },
        {
          heading: "البريد والتنبيهات",
          body: "يمكن للبائع تلقي بريد عند وصول استفسار، بلا اسم المشتري أو رقمه أو نص رسالته. الرسائل التسويقية اختيارية وتوقفها متى شئت.",
        },
        {
          heading: "ملفات الارتباط",
          body: "نستخدم الضروري فقط: ملف الجلسة، وملف الزائر والسوق المختار، وملفات قصيرة العمر لإكمال الدخول أو توثيق البريد.",
        },
        {
          heading: "لماذا يحق لنا استخدام بياناتك",
          body: "نعالجها بموافقتك الصريحة على هذه السياسة، وللأغراض المكتوبة فيها فقط. نطلب موافقة مستقلة للصوت وحفظ الموقع والتسويق والإعلانات حسب اهتمامك. وقد نحتفظ ببيانات يلزمنا القانون بحفظها. إذا تغيّر الغرض طلبنا موافقتك من جديد.",
        },
        {
          heading: "مع من نشارك",
          body: "لا نبيع بياناتك. نشارك ما يلزم فقط مع: مزوّد الرسائل النصية، ومزوّد البريد، ومزودي الذكاء الاصطناعي والبحث والصوت المذكورين أعلاه، وGoogle إذا اخترت الدخول بحسابه، ومزوّد الاستضافة وتخزين الصور. وقد نقدّم بيانات لجهة رسمية إذا ألزمنا القانون.",
        },
        {
          heading: "نقل البيانات خارج الأردن",
          body: "يعمل هؤلاء المزودون من خارج الأردن، ومنهم من يعالج البيانات في الولايات المتحدة، وخوادم الاستضافة في هولندا. قد لا يكون مستوى الحماية في بعض هذه البلدان مساويًا لما يقرره القانون الأردني. بموافقتك على هذه السياسة توافق على هذا النقل بعد علمك بذلك. إن لم توافق فلن نستطيع تقديم الخدمة، ويمكنك ترك الصوت وحده واستخدام الكتابة.",
        },
        {
          heading: "مدة الحفظ",
          body: "• بيانات الحساب والمحادثات: ما دام حسابك مفتوحًا، وتُحذف أو تُجهَّل عند حذفه.\n• سجلات الطلبات والعمولات والنزاعات والبلاغات: ما دامت لازمة لالتزام قانوني أو نزاع، وبحد أقصى 10 سنوات.\n• قد تبقى نسخة من بياناتك في النسخ الاحتياطية مدة قصيرة بعد الحذف.",
        },
        {
          heading: "مدة الحفظ لدى مزودي الصوت",
          body: "هذه المدد يحددها المزودون في وثائقهم، وقد تتغير:\n• Deepgram: نطلب منه في كل طلب ألا يحتفظ بالصوت أو النص بعد إرجاع النتيجة. يحتفظ ببيانات الاستخدام فقط، مثل مدة المقطع.\n• LiveKit: ينقل صوت المكالمة ولا يخزّنه. أوقفنا ميزة تسجيل الجلسات لديه.\n• ElevenLabs: يحتفظ بنص الرد وصوته في سجل حسابنا لديه، ولا يذكر مدة محددة لذلك. ما يُحذف من السجل قد يبقى في نسخه الاحتياطية حتى 30 يومًا، وقد يبقى بعضه في سجلات الأعطال والمراجعة.\n• Groq: لا يحتفظ بالصوت عادةً. قد يحتفظ به حتى 30 يومًا لمعالجة الأعطال أو إساءة الاستخدام.\n• Google (Gemini): يحتفظ بمحتوى الطلبات حتى 55 يومًا لكشف إساءة الاستخدام. وفي الخدمة غير المدفوعة قد يستخدمه لتحسين منتجاته وقد يراجعه بشر.",
        },
        {
          heading: "حقوقك",
          body: "يحق لك أن تعلم ببياناتك وتطلع عليها وتحصل على نسخة منها، وأن تصححها، وأن تطلب محوها أو إخفاءها أو نقلها، وأن تقيّد معالجتها أو تعترض عليها، وأن تسحب موافقتك في أي وقت بلا مقابل. سحب الموافقة لا يلغي ما تم قبله. قدّم طلبك من إعدادات حسابك أو على عنوان التواصل أدناه. ننفذه خلال 15 يوم عمل، وقد نمدد المدة مرة واحدة ونخبرك بالسبب. إن لم يرضك ردنا فلك أن تشتكي إلى وحدة حماية البيانات الشخصية في وزارة الاقتصاد الرقمي والريادة.",
        },
        {
          heading: "إذا حدث اختراق",
          body: "إذا وقع خرق لأمن بياناتك قد يلحق بك ضررًا جسيمًا، نخبرك خلال 24 ساعة من اكتشافه ونوضح ما عليك فعله، ونبلغ الوحدة المختصة خلال 72 ساعة.",
        },
        {
          heading: "العمر",
          body: "الخدمة لمن أتم 18 سنة. إذا علمنا أن قاصرًا أنشأ حسابًا بلا موافقة ولي أمره أغلقناه وحذفنا بياناته.",
        },
        {
          heading: "الحماية",
          body: "تُنقل البيانات عبر اتصال مشفّر، وتتحقق الخدمة من صلاحيتك قبل عرض أي بيانات خاصة.",
        },
        {
          heading: "التعديل",
          body: "إذا غيّرنا هذه السياسة تغييرًا مهمًا أخبرناك وطلبنا موافقتك من جديد.",
        },
        {
          heading: "التواصل",
          body: "Jassim Ghalia. يمكنك أيضًا تقديم طلبك من إعدادات حسابك.",
        },
      ],
    },
    {
      key: "privacy",
      version: "2026-11-18",
      effectiveDate: "2026-11-18",
      titleAr: "سياسة الخصوصية",
      titleEn: "Privacy Policy",
      summaryAr: "ما البيانات التي نحفظها، بما فيها البريد الاختياري، ومن يراها، وكيف تحذف حسابك.",
      legalReviewStatus: pending,
      requiresAcceptance: true,
      sections: [
        {
          heading: "بيانات الحساب الخاصة",
          body: "رقم هاتف الحساب ومدينتك ومنطقتك في الملف الشخصي خاصة بك ولا تظهر في العروض العامة. البريد الإلكتروني اختياري ولا يُحفظ إلا بعد توثيقه.",
        },
        {
          heading: "البريد والتنبيهات",
          body: "يمكن للبائع اختيار بريد موثّق لتلقي تنبيه عند وصول استفسار شراء إلى أحد إعلاناته؛ لا يتضمن التنبيه اسم المشتري أو وسيلة اتصاله أو نص رسالته. رسائل العروض التسويقية منفصلة واختيارية، ويمكن أن تصل رسالة عن كل عرض جديد منشور في سوقك بعد موافقتك الصريحة على البريد الموثق؛ يمكن إيقافها من الإعدادات أو رابط إلغاء الاشتراك. يعالج مزود البريد عنوان المرسل إليه ومحتوى الرسالة لإيصالها؛ لا نرسل عنوان بريدك أو محتوى استفساراتك إلى مزودي نماذج الذكاء الاصطناعي.",
        },
        {
          heading: "بيانات العرض العامة",
          body: "يظهر في العرض: اسم العرض ووصفه وصوره وسعره والمدينة والمنطقة العامة واسم البائع وصورته. رقم التواصل يظهر فقط إذا أضفته بنفسك للعرض.",
        },
        {
          heading: "موقع التسليم",
          body: "تعليمات التسليم في الطلب يراها طرفا الطلب فقط، وتراها إدارة السوق عند معالجة نزاع.",
        },
        {
          heading: "الاحتفاظ والحذف",
          body: "عند حذف الحساب نزيل بيانات الملف الشخصي ونغلق الجلسات ونؤرشف العروض. نحتفظ بسجلات الطلبات والعمولات والنزاعات والبلاغات لأنها سجلات معاملات وأمان؛ مدة الاحتفاظ بانتظار المراجعة القانونية لدولة الإطلاق.",
        },
      ],
    },
    {
      key: "marketplace-rules",
      version: "2026-10-02",
      effectiveDate,
      titleAr: "قواعد السوق",
      titleEn: "Marketplace Rules",
      summaryAr: "ما يُتوقع من البائعين والمشترين، وكيف تعمل البلاغات والإشراف.",
      legalReviewStatus: pending,
      requiresAcceptance: false,
      sections: [
        {
          heading: "عروض صادقة",
          body: "صف ما تبيعه بدقة، واستخدم صورك الخاصة، وحدد الكمية والسعر الحقيقيين. لا تنشر عروضًا مكررة أو مضللة.",
        },
        {
          heading: "الموقع العام فقط",
          body: "اكتب المدينة والمنطقة العامة فقط في العرض. لا تكتب رقم المنزل أو الشارع أو رابط خريطة.",
        },
        {
          heading: "البلاغات",
          body: "يمكنك الإبلاغ عن عرض أو بائع أو طلب. البلاغ وحده لا يعني عقوبة؛ تراجع الإدارة كل بلاغ وتسجل قرارها.",
        },
        {
          heading: "إجراءات الإشراف",
          body: "قد تخفي الإدارة عرضًا أو تزيله، أو تقيد حسابًا (لا بيع ولا شراء جديد) أو توقفه. تبقى سجلات الطلبات السابقة محفوظة.",
        },
      ],
    },
    {
      key: "prohibited-items",
      version: "2026-10-02",
      effectiveDate,
      titleAr: "المنتجات والخدمات المحظورة",
      titleEn: "Prohibited Items",
      summaryAr: "ما لا يُسمح بعرضه في بدينار، وكيف نطبق ذلك.",
      legalReviewStatus: pending,
      requiresAcceptance: false,
      sections: [
        {
          heading: "محظور في كل الأسواق",
          body: "الأسلحة والذخائر، المخدرات والمواد الخاضعة للرقابة، المنتجات المقلدة أو المسروقة، المحتوى الجنسي، بيع البيانات الشخصية أو الحسابات، الوثائق الرسمية، والخدمات غير القانونية.",
        },
        {
          heading: "مقيد حسب السوق",
          body: "قد تقيد بعض الأسواق فئات أو طرق تنفيذ إضافية وفق أنظمة الدولة. تظهر القيود عند النشر ويرفض الخادم العروض المخالفة.",
        },
        {
          heading: "حدود التطبيق الآلي",
          body: "يطبق جاسم قيودًا محددة على الفئات وأنواع العروض وطرق التنفيذ وبعض الكلمات المعروفة. هذا لا يضمن اكتشاف كل مخالفة، لذلك نعتمد أيضًا على البلاغات ومراجعة الإدارة.",
        },
      ],
    },
    {
      key: "fees",
      version: "2026-10-02",
      effectiveDate,
      titleAr: "الرسوم والعمولة",
      titleEn: "Commission & Fees",
      summaryAr: `عمولة جاسم ${feePercent()}% على البائع من قيمة كل طلب مكتمل جديد.`,
      legalReviewStatus: pending,
      requiresAcceptance: false,
      sections: [
        {
          heading: "من يدفع",
          body: `يتحمل البائع عمولة جاسم بنسبة ${feePercent()}% من قيمة الطلب. لا يضيف جاسم أي رسوم على المشتري.`,
        },
        {
          heading: "متى تُحتسب",
          body: "تُثبَّت نسبة العمولة في الطلب لحظة إنشائه ولا تتغير بعد ذلك. تُسجل المستحقات عند اكتمال الطلب فقط (بما في ذلك نزاع يُحسم لصالح البائع)، ولا تُسجل للطلبات الملغاة أو التي يُحسم نزاعها لصالح المشتري.",
        },
        {
          heading: "الطلبات السابقة",
          body: "الطلبات التي أُنشئت قبل تحديث النسبة تحتفظ بنسبتها المسجلة وقت إنشائها.",
        },
        {
          heading: "السداد",
          body: "لا يتوفر سداد إلكتروني للمستحقات في النسخة الحالية.",
        },
      ],
    },
    {
      key: "sponsored-listings",
      version: "2026-10-02",
      effectiveDate,
      titleAr: "العروض الممولة",
      titleEn: "Sponsored Listings",
      summaryAr: "كيف نميز العروض الممولة عن النتائج العادية.",
      legalReviewStatus: pending,
      requiresAcceptance: false,
      sections: [
        {
          heading: "تمييز واضح",
          body: "كل عرض يظهر بترتيب ممول يحمل شارة «إعلان ممول». لا نعرض الترويج المدفوع كنتيجة عادية.",
        },
        {
          heading: "الأهلية",
          body: "يظهر العرض الممول فقط إذا كان منشورًا ومطابقًا لبحثك وسوقك وفئته.",
        },
        {
          heading: "الحالة الحالية",
          body: "الترويج في هذه النسخة تجريبي ولا يتضمن أي دفع حقيقي.",
        },
      ],
    },
    {
      key: "disputes-refunds",
      version: "2026-10-02",
      effectiveDate,
      titleAr: "النزاعات والاسترداد",
      titleEn: "Disputes & Refunds",
      summaryAr: "ماذا يحدث إذا لم يصل الطلب أو كان مختلفًا.",
      legalReviewStatus: pending,
      requiresAcceptance: false,
      sections: [
        {
          heading: "فتح نزاع",
          body: "بعد أن يرفع البائع إثبات التسليم، يمكن للمشتري تأكيد الاستلام أو فتح نزاع مع وصف المشكلة والأدلة.",
        },
        {
          heading: "قرار الإدارة",
          body: "تراجع إدارة السوق النزاع وتقرر إكمال الطلب أو إلغاءه. يُسجل القرار والسبب في سجل الطلب.",
        },
        {
          heading: "الاسترداد",
          body: "لأن الدفع يتم حاليًا مباشرة بين الطرفين، لا يجري جاسم استردادًا ماليًا. سياسة الاسترداد عبر مزود دفع ستُعلن قبل تفعيل الدفع داخل التطبيق.",
        },
      ],
    },
    {
      key: "account-deletion",
      version: "2026-10-02",
      effectiveDate,
      titleAr: "حذف الحساب والبيانات",
      titleEn: "Account & Data Deletion",
      summaryAr: "كيف تحذف حسابك وما الذي نحتفظ به.",
      legalReviewStatus: pending,
      requiresAcceptance: false,
      sections: [
        {
          heading: "كيف تحذف حسابك",
          body: "من الإعدادات اختر «حذف الحساب» وأدخل كلمة المرور. يجب إنهاء الطلبات والنزاعات المفتوحة أولًا.",
        },
        {
          heading: "ما يحدث فورًا",
          body: "تُغلق كل الجلسات، وتُؤرشف عروضك، ويُزال اسمك ورقمك وموقعك الخاص وصورتك، وتُحذف محادثاتك مع المساعد وسلتك.",
        },
        {
          heading: "ما نحتفظ به",
          body: "سجلات الطلبات والعمولات والنزاعات والبلاغات تبقى لأنها سجلات معاملات وأمان، وتظهر فيها بيانات الطلب كما كانت وقت إنشائه. مدة الاحتفاظ بانتظار المراجعة القانونية.",
        },
        {
          heading: "لا يمكن التراجع",
          body: "الحذف نهائي. يمكنك لاحقًا إنشاء حساب جديد.",
        },
      ],
    },
    {
      // JassimAI privacy notice. Every statement below is grounded in the current code (Google
      // identity storage, AI conversation processing, opt-in memory, SMS verification); items
      // marked «بانتظار» need the owner's or counsel's confirmation before the legal sign-off.
      key: "privacy",
      version: "2026-11-13",
      effectiveDate: "2026-11-13",
      titleAr: "سياسة الخصوصية — JassimAI",
      titleEn: "JassimAI Privacy Policy",
      summaryAr: "ما البيانات التي يحفظها JassimAI (جاسم، سابقًا جاسم)، ولماذا، ومع من تُشارك، وكيف تطلب حذفها.",
      legalReviewStatus: pending,
      requiresAcceptance: true,
      sections: [
        {
          heading: "من نحن",
          body: "JassimAI (جاسم) مساعد ذكي بالعربية يساعدك في المحادثة العامة وفي البيع والشراء داخل سوق JassimAI. تنطبق هذه السياسة على الموقع jassimai.com وتطبيقه.",
        },
        {
          heading: "بيانات الحساب",
          body: "نحفظ رقم هاتفك بعد التحقق منه برسالة نصية، واسم العرض الذي تختاره، ومدينتك ومنطقتك إن أضفتها، وكلمة المرور بصيغة مشفّرة غير قابلة للاسترجاع. رقم الهاتف والمدينة والمنطقة في ملفك الشخصي خاصة ولا تظهر في العروض العامة.",
        },
        {
          heading: "تسجيل الدخول بحساب Google",
          body: "إذا اخترت الدخول بحساب Google نطلب فقط الهوية الأساسية (openid والبريد الإلكتروني والملف العام). نتحقق من الرمز الذي يرسله Google، ثم نحفظ معرّف حسابك في Google وبريدك الإلكتروني المؤكد لربطهما بحسابك، بعد التحقق من رقم هاتفك. لا نطلب الوصول إلى بريدك أو ملفاتك أو أي خدمة أخرى في Google، ولا نستخدم بيانات Google للإعلانات، ولا نرسل بريدك أو معرّفك في Google إلى مزودي نماذج الذكاء الاصطناعي.",
        },
        {
          heading: "محادثات الذكاء الاصطناعي",
          body: "نحفظ رسائلك وردود جاسم في سجل المحادثة لتتابعها وليفهم جاسم السياق داخل المحادثة نفسها. لتوليد الرد يُرسَل نص رسالتك وجزء محدود من سياق المحادثة إلى مزوّد نموذج ذكاء اصطناعي يعمل لصالحنا. التذكّر بين المحادثات المختلفة مطفأ افتراضيًا ولا يعمل إلا إذا فعّلته بنفسك، ويمكنك إيقافه في أي وقت. لا تكتب في المحادثة بيانات حساسة لا تريد معالجتها.",
        },
        {
          heading: "بيانات العروض والطلبات",
          body: "يظهر في العرض المنشور: اسمه ووصفه وصوره وسعره والمدينة والمنطقة العامة واسم البائع وصورته. رقم التواصل لا يظهر إلا إذا أضفته بنفسك للعرض. تعليمات التسليم في الطلب يراها طرفا الطلب فقط، وتراها إدارة السوق عند معالجة نزاع. في النسخة الحالية لا يجمع JassimAI المدفوعات ولا يحفظ بيانات بطاقات الدفع.",
        },
        {
          heading: "ملفات تعريف الارتباط",
          body: "نستخدم ملفات ارتباط ضرورية لتشغيل الخدمة: ملف الجلسة لإبقائك مسجّلًا، وملف قصير العمر (عشر دقائق) لإكمال الدخول بحساب Google.",
        },
        {
          heading: "مع من تُشارك البيانات",
          body: "لا نبيع بياناتك. نشارك ما يلزم فقط مع مزودين يعملون لصالحنا: مزوّد الرسائل النصية لإرسال رمز التحقق إلى رقمك، ومزوّد نموذج الذكاء الاصطناعي لمعالجة نص المحادثة، وGoogle عند اختيارك الدخول بحسابه، ومزوّد الاستضافة وتخزين الصور الذي يشغّل الخدمة.",
        },
        {
          heading: "طلباتك والحذف",
          body: "يمكنك من حسابك طلب الاطلاع على بياناتك أو تصديرها أو تصحيحها أو حذف حسابك. عند حذف الحساب نزيل بيانات الملف الشخصي ونغلق الجلسات ونؤرشف العروض، ونحتفظ بسجلات الطلبات والعمولات والنزاعات والبلاغات لأنها سجلات معاملات وأمان؛ مدة الاحتفاظ بانتظار المراجعة القانونية لدولة الإطلاق.",
        },
        {
          heading: "الحماية",
          body: "تُنقل البيانات عبر اتصال مشفّر (HTTPS)، وتتحقق الخدمة من صلاحيتك على الخادم قبل عرض أي بيانات خاصة بحساب أو نشاط تجاري.",
        },
        {
          heading: "بانتظار المراجعة القانونية",
          body: "هذه الصياغة نسخة منتج قبل المراجعة القانونية لدولة الإطلاق. بيانات الجهة المالكة القانونية وبريد التواصل للخصوصية ستُضاف بعد اعتمادها.",
        },
      ],
    },
  ];
}

export function currentPolicies(): PolicyDocument[] {
  const byKey = new Map<string, PolicyDocument>();
  const today = new Date().toISOString().slice(0, 10);
  for (const document of documents()) {
    if (document.effectiveDate > today) continue;
    const current = byKey.get(document.key);
    if (!current || current.effectiveDate < document.effectiveDate)
      byKey.set(document.key, document);
  }
  return [...byKey.values()];
}

export function currentPolicy(key: string): PolicyDocument | undefined {
  return currentPolicies().find((document) => document.key === key);
}

export function registrationAcceptancePolicies() {
  return currentPolicies().filter((document) => document.requiresAcceptance);
}

/** The privacy document as shown, with the owner's contact details when the deployment has them. */
export function withPrivacyContact(document: PolicyDocument, env: NodeJS.ProcessEnv = process.env): PolicyDocument {
  if (document.key !== "privacy") return document;
  const email = env.DINAR_PRIVACY_EMAIL?.trim();
  const whatsapp = env.DINAR_PRIVACY_WHATSAPP?.trim();
  const lines = [email && `البريد: ${email}`, whatsapp && `واتساب فقط، لا للاتصال: ${whatsapp}`].filter(Boolean);
  if (!lines.length) return document;
  return {
    ...document,
    sections: document.sections.map((section) =>
      section.heading === "التواصل" ? { ...section, body: [section.body, ...lines].join("\n") } : section),
  };
}
