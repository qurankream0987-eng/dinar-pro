/**
 * Owner secret-intake catalog. Every variable name here is read by the application code
 * (file references next to each integration), except the few marked "PLANNED": keys the owner
 * approved for the next steps (model gateways, paid Gemini), stored now and read once that code lands. The server accepts writes
 * ONLY for names listed as fields of a CONFIGURABLE integration — anything else is refused.
 *
 * kind:
 *  - "secret": private credential. Never echoed back, never logged, never VITE_.
 *  - "public": a public identifier the browser also receives (VITE_ names are build-time:
 *              they take effect only after a rebuild/redeploy).
 *  - "config": non-secret setting (flag, URL, list).
 */
export type FieldKind = "secret" | "public" | "config";
export type FieldSpec = {
  name: string;
  label: string;
  kind: FieldKind;
  required: boolean;
  /** Exact accepted values, when the code accepts a fixed set. */
  options?: readonly string[];
  format?: "url" | "email" | "json-service-account" | "integer" | "csv" | "google-client-id" | "twilio-sid";
  /** Prefix the provider documents for this credential (a warning only, never blocks). */
  expectedPrefix?: string;
  /** VITE_ variables are compiled into the frontend: a rebuild is needed. */
  buildTime?: boolean;
  hint?: string;
};
export type IntegrationStatusClass = "CONFIGURABLE" | "DEFERRED" | "NOT_IMPLEMENTED" | "NOT_OFFERED";
export type IntegrationSpec = {
  id: string;
  provider: string;
  purpose: string;
  status: IntegrationStatusClass;
  required10: "REQUIRED" | "OPTIONAL";
  paid: "FREE_TIER" | "PAID" | "USAGE" | "FREE";
  codeRefs: string[];
  fields: FieldSpec[];
  callbacks?: string[];
  notes?: string[];
  /** Read-only names shown for context; this workspace never writes them. */
  lockedNames?: string[];
  verify?: "groq" | "openrouter" | "resend" | "brave";
  /** Stored now; the code that reads it is the next approved step. */
  planned?: boolean;
};

const s = (name: string, label: string, extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, label, kind: "secret", required: true, ...extra });
const c = (name: string, label: string, extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, label, kind: "config", required: false, ...extra });
const p = (name: string, label: string, extra: Partial<FieldSpec> = {}): FieldSpec => ({ name, label, kind: "public", required: true, ...extra });

export const INTEGRATIONS: readonly IntegrationSpec[] = [
  {
    id: "deepseek", provider: "DeepSeek", purpose: "نموذج المحادثة الأساسي المعتمد حاليًا", status: "CONFIGURABLE",
    required10: "REQUIRED", paid: "USAGE", codeRefs: ["artifacts/api-server/src/ai/model-gateway.ts"],
    fields: [s("DINAR_DEEPSEEK_API_KEY", "مفتاح DeepSeek API")],
    lockedNames: ["DINAR_AI_PROVIDER", "DINAR_AI_MODEL", "BDINAR_BLOCK_MODEL_CALLS", "DINAR_LIVE_PROVIDERS_ENABLED"],
    notes: ["النموذج المعتمد ومزوّده لا يُغيَّران من هنا.", "كل طلب إلى DeepSeek مدفوع؛ لا يوجد فحص مجاني."],
  },
  {
    id: "groq", provider: "Groq", purpose: "تحويل الصوت إلى نص، وفهم الصور، وصوت Orpheus العربي، ونموذج احتياطي مجاني", status: "CONFIGURABLE",
    required10: "REQUIRED", paid: "FREE_TIER",
    codeRefs: ["artifacts/api-server/src/ai/model-gateway.ts", "artifacts/api-server/src/ai/groq-listing-image-policy-reviewer.ts"],
    fields: [
      s("GROQ_API_KEY", "مفتاح Groq API", { expectedPrefix: "gsk_" }),
      c("DINAR_PUBLICATION_IMAGE_REVIEW", "مراجعة صور الإعلانات قبل النشر", { options: ["enabled", "disabled"] }),
    ],
    notes: ["مفتاح واحد يكفي للصوت إلى نص (Whisper) وفهم الصور وصوت Orpheus العربي."],
    verify: "groq",
  },
  {
    id: "openrouter", provider: "OpenRouter", purpose: "نماذج مجانية (Gemma) وتحليل الصور", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "FREE_TIER", codeRefs: ["artifacts/api-server/src/ai/model-gateway.ts"],
    fields: [s("OPENROUTER_API_KEY", "مفتاح OpenRouter API", { expectedPrefix: "sk-or-" })],
    lockedNames: ["DINAR_GEMMA_FREE_ONLY", "DINAR_APPROVED_FREE_OPENROUTER_MODELS", "DINAR_AI_VISION_PROVIDER", "DINAR_AI_VISION_MODEL"],
    notes: ["اختيار نماذج Gemma المعتمدة لا يُغيَّر من هنا.", "اضبط حد الرصيد في OpenRouter على صفر لتبقى النماذج المجانية فقط."],
    verify: "openrouter",
  },
  {
    id: "vercel-ai-gateway", provider: "Vercel AI Gateway", purpose: "بوابة نماذج إضافية (اقتصادي/قياسي/متقدم) بحساب واحد", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "USAGE", codeRefs: ["artifacts/api-server/src/ai/model-gateway.ts"], 
    fields: [s("DINAR_VERCEL_AI_GATEWAY_API_KEY", "مفتاح Vercel AI Gateway")],
    notes: ["يستخدمه الموجّه لنماذج الكتالوج ذات البوابة VERCEL؛ وجوده وحده لا يغيّر النموذج الحالي."],
  },
  {
    id: "cloudflare-workers-ai", provider: "Cloudflare Workers AI", purpose: "نماذج مجانية إضافية من مزوّد ثانٍ", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "FREE_TIER", codeRefs: ["artifacts/api-server/src/ai/free-model-policy.ts"], 
    fields: [
      c("DINAR_CLOUDFLARE_AI_ACCOUNT_ID", "Account ID", { required: true }),
      s("DINAR_CLOUDFLARE_AI_API_TOKEN", "API token (صلاحية Workers AI فقط)"),
    ],
    notes: ["منفصل عن مفاتيح Jassim Connect. يستخدمه الموجّه لنماذج الكتالوج ذات البوابة CLOUDFLARE."],
  },
  {
    id: "gemini-paid", provider: "Google Gemini (مدفوع)", purpose: "Gemini Flash-Lite كفئة اقتصادية", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "USAGE", codeRefs: ["artifacts/api-server/src/ai/model-gateway.ts"], 
    fields: [s("DINAR_GEMINI_API_KEY", "مفتاح Gemini API (حساب مدفوع)", { expectedPrefix: "AIza" })],
    notes: ["يستخدمه الموجّه لنماذج الكتالوج ذات البوابة GEMINI. مفتاح القياس DINAR_BENCH_GEMINI_API_KEY منفصل ولا يُكتب من هنا."],
  },
  {
    id: "nvidia", provider: "NVIDIA (تقييم مجاني)", purpose: "نماذج مجانية للتجربة فقط", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "FREE_TIER", codeRefs: ["artifacts/api-server/src/ai/model-gateway.ts"],
    fields: [s("DINAR_NVIDIA_API_KEY", "مفتاح NVIDIA API", { expectedPrefix: "nvapi-" })],
    notes: ["للتقييم فقط: لا يُستخدم أبداً في الإنتاج، حتى لو وُضع المفتاح."],
  },
  {
    id: "embeddings", provider: "Embeddings (عبر Cloudflare أو OpenRouter أو Vercel AI Gateway)", purpose: "البحث الدلالي (داخل قاعدة البيانات، بلا إضافات)", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "USAGE", codeRefs: ["artifacts/api-server/src/ai/semantic-embeddings.ts"],
    fields: [
      c("DINAR_EMBEDDINGS_ENDPOINT", "البوابة", { options: ["OPENROUTER", "VERCEL", "CLOUDFLARE"], required: true }),
      c("DINAR_EMBEDDINGS_MODEL", "اسم نموذج التضمين (مع Cloudflare يمكن تركه فارغًا: ‎@cf/baai/bge-m3)"),
      c("DINAR_EMBEDDINGS_DAILY_CALL_LIMIT", "سقف الاستدعاءات اليومي (افتراضي 2000)"),
      c("DINAR_EMBEDDINGS_DAILY_TOKEN_LIMIT", "سقف الرموز اليومي (افتراضي 500000)"),
      c("DINAR_EMBEDDINGS_PRICE_PER_MTOK_USD", "سعر المليون رمز بالدولار (لتقدير التكلفة)"),
    ],
    lockedNames: ["DINAR_HYBRID_SEARCH"],
    notes: ["يستخدم مفتاح البوابة المختارة نفسه، بلا مزوّد جديد. التشغيل (DINAR_HYBRID_SEARCH=true) لا يُكتب من هنا؛ يضبطه المالك في Railway ثم يُعاد النشر."],
  },
  {
    id: "voice-input", provider: "Deepgram Nova-3", purpose: "تحويل الرسائل الصوتية إلى نص باللهجة", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "USAGE", codeRefs: ["artifacts/api-server/src/lib/voice-transcription.ts"],
    fields: [
      c("DINAR_STT_ENGINE", "محرك فهم الصوت", { options: ["GROQ", "DEEPGRAM"] }),
      s("DEEPGRAM_API_KEY", "مفتاح Deepgram", { required: false }),
      c("DINAR_LIVE_DICTATION", "يظهر الكلام في خانة الكتابة أثناء التسجيل؛ يحتاج DEEPGRAM (true لتشغيله)"),
    ],
    notes: ["إذا تعذّر Deepgram يُستخدم Groq تلقائيًا ما دام مفتاحه موجودًا."],
  },
  {
    id: "live-call", provider: "LiveKit (Jassim Live)", purpose: "مكالمة صوتية مباشرة مع جاسم", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "FREE_TIER", codeRefs: ["artifacts/api-server/src/lib/live-call.ts", "deploy/jassim-voice-agent/README.md"],
    fields: [
      c("LIVEKIT_URL", "عنوان LiveKit (يبدأ بـ wss://)"),
      s("LIVEKIT_API_KEY", "مفتاح LiveKit", { required: false }),
      s("LIVEKIT_API_SECRET", "سر LiveKit", { required: false }),
      c("DINAR_LIVE_CALL_MINUTES", "أطول مكالمة بالدقائق (افتراضي 5)", { format: "integer" }),
      c("DINAR_MEDIA_QUOTAS", "حصص الباقات من المكالمات والرسائل الصوتية والقراءة والبحث (JSON، تعمل مع DINAR_VOICE_SAVINGS)"),
      c("DINAR_LISTING_LIMITS", "حد الإعلانات المنشورة شهريًا لكل باقة (true لتشغيله)"),
      c("DINAR_PAID_EXTRAS", "بيع باقة الشحن والإعلانات الإضافية (true لتشغيله)"),
      c("DINAR_JASSIM_PAY", "«جاسم ادفع»: حفظ بطاقة بموافقة صاحبها والدفع بها بعد «نعم» على كل سعر (true لتشغيله)"),
      c("DINAR_PAY_FORM", "البطاقة تُكتب في حقول مزوّد الدفع الآمنة داخل بطاقة جاسم، بدل نموذجه الجاهز الذي قد يطلب رمزًا بالبريد (true لتشغيله)"),
      c("DINAR_LIVE_DAILY_MINUTES", "دقائق المكالمات اليومية لكل الموقع (افتراضي 30)", { format: "integer" }),
      c("DINAR_FAST_CALLS", "رد أسرع في المكالمات: يبدأ الكلام من أول جملة (true لتشغيلها)"),
      c("DINAR_VOICE_PROFILES", "أصوات جاسم الأربعة واختيارها حسب المستخدم ولهجته (true لتشغيلها)"),
      c("DINAR_LIVE_ACCOUNT_DAILY_CALLS", "مكالمات كل حساب في اليوم (افتراضي 3)", { format: "integer" }),
    ],
    lockedNames: ["DINAR_JASSIM_LIVE"],
    notes: ["تحتاج المكالمة خدمة الصوت المنفصلة (deploy/jassim-voice-agent) بالمفاتيح نفسها، ولا تُنشر إلا بموافقة المالك.", "التشغيل (DINAR_JASSIM_LIVE=true) لا يُكتب من هنا؛ يضبطه المالك في Railway."],
  },
  {
    id: "voice-output", provider: "صوت «استمع» (المتصفح / ElevenLabs / Azure أردني / Groq Orpheus / Piper)", purpose: "قراءة ردود جاسم بصوت عربي", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "FREE_TIER", codeRefs: ["artifacts/api-server/src/lib/voice-speech.ts", "deploy/piper-tts/README.md"],
    fields: [
      c("DINAR_TTS_ENGINE", "محرك الصوت", { options: ["BROWSER", "ELEVENLABS", "AZURE", "GROQ", "PIPER"] }),
      s("ELEVEN_API_KEY", "مفتاح ElevenLabs", { required: false }),
      c("DINAR_ELEVEN_VOICE_ID", "معرّف الصوت (Voice ID) من ElevenLabs؛ الافتراضي Bilal A"),
      c("DINAR_ELEVEN_ZERO_RETENTION", "تأكيد تفعيل Zero Retention من ElevenLabs", { options: ["true", "false"] }),
      c("DINAR_ELEVEN_MONTHLY_CHAR_LIMIT", "سقف أحرف ElevenLabs الشهري (افتراضي 60000)", { format: "integer" }),
      c("DINAR_ELEVEN_DAILY_CHAR_LIMIT", "سقف أحرف ElevenLabs اليومي (افتراضي 2000)", { format: "integer" }),
      s("DINAR_AZURE_SPEECH_KEY", "مفتاح Azure Speech", { required: false }),
      c("DINAR_AZURE_SPEECH_REGION", "منطقة Azure (مثل uaenorth)"),
      c("DINAR_AZURE_TTS_VOICE", "الصوت الأردني: تيم أو سنا", { options: ["TAIM", "SANA"] }),
      c("DINAR_AZURE_TTS_DAILY_CHAR_LIMIT", "سقف الأحرف اليومي (افتراضي 16000)", { format: "integer" }),
      c("DINAR_GROQ_TTS_VOICE", "صوت Groq", { options: ["abdullah", "fahad", "sultan", "lulwa", "noura", "aisha"] }),
      c("DINAR_PIPER_TTS_URL", "عنوان خدمة Piper الداخلي"),
      c("DINAR_PIPER_VOICE", "صوت Piper"),
    ],
    notes: ["ELEVENLABS يحتاج المفتاح، ويُدفع بالحرف، ولا يعمل إلا لمن وافق على استخدام الصوت. Zero Retention لحسابات Enterprise فقط: لا تضع true قبل تأكيد ElevenLabs، وإلا رفض الطلبات.", "AZURE صوت أردني يُدفع بالحرف، وعند بلوغ السقف ينتقل إلى Piper ثم إلى صوت الجهاز.", "GROQ يستخدم مفتاح Groq نفسه، وإذا تعذّر ينتقل إلى Piper ثم إلى صوت الجهاز. خدمة Piper منفصلة (deploy/piper-tts) ولا تُنشر إلا بموافقة المالك."],
  },
  {
    id: "web-search", provider: "Brave / Tavily / Google CSE / SearXNG", purpose: "البحث في الويب داخل المحادثة", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "FREE_TIER", codeRefs: ["artifacts/api-server/src/ai/search-providers.ts"],
    fields: [
      c("DINAR_WEB_SEARCH_PROVIDER", "المزوّد", { options: ["BRAVE", "TAVILY", "GOOGLE_CSE", "SEARXNG", "CLOUDFLARE"], required: true }),
      s("DINAR_BRAVE_SEARCH_API_KEY", "مفتاح Brave Search", { required: false }),
      s("DINAR_TAVILY_API_KEY", "مفتاح Tavily", { required: false, expectedPrefix: "tvly-" }),
      s("DINAR_GOOGLE_CSE_API_KEY", "مفتاح Google CSE", { required: false }),
      c("DINAR_GOOGLE_CSE_ENGINE_ID", "معرّف محرك Google CSE"),
      c("DINAR_SEARXNG_URL", "رابط خادم SearXNG", { format: "url" }),
      c("DINAR_CLOUDFLARE_SEARCH_ENGINE", "محرك بحث Cloudflare", { options: ["linkup", "ceramic", "exa"] }),
      c("DINAR_WEB_SEARCH_ENABLED", "تشغيل البحث", { options: ["true", "false"] }),
      c("DINAR_WEB_SEARCH_DAILY_LIMIT", "الحد اليومي للبحث", { format: "integer" }),
    ],
    notes: ["أدخل مفتاح المزوّد الذي اخترته فقط.", "CLOUDFLARE يستخدم مفتاح المحادثة وبوابتها نفسها ورصيدها، وإن وُجد مفتاح Brave فهو الاحتياط."],
    verify: "brave",
  },
  {
    id: "web-reader", provider: "قارئ الصفحات (بلا مزوّد خارجي)", purpose: "قراءة صفحة ويب عامة يرسلها المستخدم", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "FREE", codeRefs: ["artifacts/api-server/src/ai/web-reader.ts"],
    fields: [c("DINAR_WEB_READ_ENABLED", "تشغيل قارئ الصفحات", { options: ["true", "false"], required: true })],
  },
  {
    id: "google-oauth", provider: "Google OAuth", purpose: "تسجيل الدخول بحساب Google", status: "CONFIGURABLE",
    required10: "REQUIRED", paid: "FREE", codeRefs: ["artifacts/api-server/src/lib/google-identity.ts"],
    fields: [
      p("GOOGLE_OAUTH_CLIENT_ID", "Client ID (الخادم)", { format: "google-client-id" }),
      p("VITE_GOOGLE_CLIENT_ID", "Client ID (الواجهة) — القيمة نفسها", { format: "google-client-id", buildTime: true }),
    ],
    callbacks: ["أضف رابط Acceptance إلى Authorized JavaScript origins في Google Cloud Console."],
  },
  {
    id: "resend", provider: "Resend", purpose: "بريد التحقق من الحساب فقط", status: "CONFIGURABLE",
    required10: "REQUIRED", paid: "FREE_TIER",
    codeRefs: ["artifacts/api-server/src/lib/resend-email.ts", "artifacts/api-server/src/lib/email-auth-tickets.ts"],
    fields: [
      s("RESEND_API_KEY", "مفتاح Resend API", { expectedPrefix: "re_" }),
      c("RESEND_FROM_EMAIL", "عنوان المرسل", { format: "email", required: true }),
      c("DINAR_EMAIL_STAGING_ALLOWLIST", "العناوين المسموح بالإرسال إليها في Acceptance", { format: "csv" }),
    ],
    notes: ["يجب أن يكون نطاق عنوان المرسل موثقًا في Resend."],
    verify: "resend",
  },
  {
    id: "firebase-push", provider: "Firebase Cloud Messaging", purpose: "الإشعارات الفورية", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "FREE", codeRefs: ["artifacts/api-server/src/lib/push.ts", "artifacts/dinar/src/components/PushSettingsCard.tsx"],
    fields: [
      s("FIREBASE_SERVICE_ACCOUNT_JSON", "ملف حساب الخدمة (JSON كامل)", { format: "json-service-account" }),
      p("VITE_FIREBASE_API_KEY", "Web API Key", { buildTime: true }),
      p("VITE_FIREBASE_AUTH_DOMAIN", "Auth domain", { buildTime: true }),
      p("VITE_FIREBASE_PROJECT_ID", "Project ID", { buildTime: true }),
      p("VITE_FIREBASE_MESSAGING_SENDER_ID", "Messaging sender ID", { buildTime: true }),
      p("VITE_FIREBASE_APP_ID", "App ID", { buildTime: true }),
      p("VITE_FIREBASE_VAPID_KEY", "Web Push certificate (VAPID public key)", { buildTime: true }),
      c("DINAR_PUSH", "تشغيل الإشعارات", { options: ["true", "false"] }),
    ],
    notes: ["قيم VITE_FIREBASE_* عامة بطبيعتها (إعداد تطبيق الويب)، أما ملف حساب الخدمة فسري."],
  },
  {
    id: "object-storage", provider: "Railway Object Storage (S3-compatible)", purpose: "تخزين الصور والملفات", status: "CONFIGURABLE",
    required10: "REQUIRED", paid: "USAGE", codeRefs: ["artifacts/api-server/src/lib/s3ObjectStorage.ts", "artifacts/api-server/src/lib/objectStorage.ts"],
    fields: [
      c("OBJECT_STORAGE_PROVIDER", "نوع التخزين", { options: ["s3"], required: true }),
      s("OBJECT_STORAGE_S3_ACCESS_KEY_ID", "Access key ID"),
      s("OBJECT_STORAGE_S3_SECRET_ACCESS_KEY", "Secret access key"),
      c("OBJECT_STORAGE_S3_BUCKET", "اسم الحاوية (Bucket)", { required: true }),
      c("OBJECT_STORAGE_S3_ENDPOINT", "Endpoint", { format: "url", required: true }),
      c("OBJECT_STORAGE_S3_REGION", "المنطقة (Region)", { required: true }),
      c("OBJECT_STORAGE_S3_URL_STYLE", "نمط الروابط", { options: ["path", "virtual"] }),
      c("OBJECT_STORAGE_S3_PRIVATE_PREFIX", "بادئة الملفات الخاصة"),
      c("OBJECT_STORAGE_S3_PUBLIC_PREFIXES", "بادئات الملفات العامة", { format: "csv" }),
    ],
    notes: ["مُعدّ حاليًا ويعمل في Acceptance؛ تغيير أي قيمة قد يوقف رفع الصور."],
  },
  {
    id: "maps", provider: "MapLibre (رابط نمط الخريطة)", purpose: "عرض الخرائط وتتبع السائق", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "FREE", codeRefs: ["artifacts/dinar/src/features/maps/map-style.ts"],
    fields: [p("VITE_DINAR_MAP_STYLE_URL", "رابط نمط الخريطة (style.json)", { format: "url", buildTime: true })],
  },
  {
    id: "twilio", provider: "Twilio Messaging", purpose: "رسائل SMS للتحقق من رقم الهاتف", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "PAID", codeRefs: ["artifacts/api-server/src/lib/sms/twilio-messaging.ts"],
    fields: [
      s("TWILIO_ACCOUNT_SID", "Account SID", { format: "twilio-sid", expectedPrefix: "AC" }),
      s("TWILIO_API_KEY_SID", "API key SID", { format: "twilio-sid", expectedPrefix: "SK" }),
      s("TWILIO_API_KEY_SECRET", "API key secret"),
      s("TWILIO_MESSAGING_SERVICE_SID", "Messaging service SID", { format: "twilio-sid", expectedPrefix: "MG" }),
      c("DINAR_SMS_ALLOWED_COUNTRY_PREFIXES", "بادئات الدول المسموحة", { format: "csv" }),
      c("DINAR_SMS_STAGING_ALLOWLIST", "الأرقام المسموح بالإرسال إليها في Acceptance", { format: "csv" }),
    ],
    lockedNames: ["DINAR_PHONE_VERIFICATION_PROVIDER"],
    notes: ["المفاتيح فقط: Acceptance تبقى على مزوّد التحقق التجريبي، ولا تُرسل رسائل حقيقية حتى تغيّر المزوّد بقرار منفصل."],
  },
  // ── Deferred by owner: listed, never writable here ──
  {
    id: "whop", provider: "Whop", purpose: "المدفوعات والاشتراكات (المفاتيح فقط)", status: "CONFIGURABLE",
    required10: "OPTIONAL", paid: "PAID", codeRefs: ["artifacts/api-server/src/lib/whop/config.ts", "artifacts/api-server/src/lib/billing/whop.ts"],
    fields: [
      s("WHOP_API_KEY", "مفتاح Whop API (الإنتاج)"),
      s("WHOP_WEBHOOK_SECRET", "سر توقيع Webhook"),
      c("WHOP_COMPANY_ID", "معرّف الشركة (biz_…)", { required: true, expectedPrefix: "biz_" }),
    ],
    lockedNames: ["WHOP_ENABLED", "WHOP_ENVIRONMENT", "DINAR_WHOP_BILLING_ENABLED", "WHOP_BILLING_WEBHOOK_SECRET"],
    notes: ["حفظ المفاتيح لا يشغّل الدفع: WHOP_ENABLED وWHOP_ENVIRONMENT لا يُكتبان من هنا، وتبقى Acceptance بلا مدفوعات حقيقية حتى قرار منفصل."],
  },
  { id: "jassim-ads-billing", provider: "Jassim Ads (فوترة الحملات)", purpose: "دفع ميزانيات الإعلانات", status: "DEFERRED", required10: "OPTIONAL", paid: "PAID", codeRefs: ["artifacts/api-server/src/lib/jassim-ads.ts"], fields: [] },
  { id: "connect", provider: "Jassim Connect (Cloudflare, Spaceship)", purpose: "ربط الأنظمة والنطاقات", status: "DEFERRED", required10: "OPTIONAL", paid: "PAID", codeRefs: ["artifacts/api-server/src/connect/provider-registry.ts"], fields: [] },
  { id: "meta-ads", provider: "Meta Ads", purpose: "إعلانات فيسبوك وإنستغرام", status: "DEFERRED", required10: "OPTIONAL", paid: "PAID", codeRefs: ["artifacts/api-server/src/ai/external-ads-contract.ts"], fields: [] },
  { id: "google-ads", provider: "Google Ads", purpose: "إعلانات Google", status: "DEFERRED", required10: "OPTIONAL", paid: "PAID", codeRefs: ["artifacts/api-server/src/ai/external-ads-contract.ts"], fields: [] },
  // ── Not implemented in code ──
  { id: "whatsapp", provider: "WhatsApp", purpose: "رسائل واتساب", status: "NOT_IMPLEMENTED", required10: "OPTIONAL", paid: "PAID", codeRefs: ["artifacts/api-server/src/lib/whatsapp-readiness.ts"], fields: [], notes: ["لا يوجد مرسِل في الكود؛ أي مفتاح لن يُستخدم."] },
  { id: "monitoring", provider: "مراقبة الأخطاء", purpose: "تتبع الأعطال", status: "NOT_IMPLEMENTED", required10: "OPTIONAL", paid: "FREE_TIER", codeRefs: ["artifacts/api-server/src/lib/monitoring.ts"], fields: [], notes: ["لا يوجد محوّل لمزوّد خارجي في الكود."] },
  // ── Implemented but intentionally not offered ──
  { id: "openai", provider: "OpenAI", purpose: "نموذج بديل مدفوع", status: "NOT_OFFERED", required10: "OPTIONAL", paid: "PAID", codeRefs: ["artifacts/api-server/src/ai/model-gateway.ts"], fields: [], notes: ["غير مطلوب: يكرر DeepSeek وGroq، وهو مدفوع."] },
];

export const WRITABLE_FIELDS: ReadonlyMap<string, { integration: IntegrationSpec; field: FieldSpec }> = new Map(
  INTEGRATIONS.filter((i) => i.status === "CONFIGURABLE").flatMap((integration) =>
    integration.fields.map((field) => [field.name, { integration, field }] as const),
  ),
);

/** Railway-reserved and safety-critical names this workspace may never write. */
const FORBIDDEN = /^(RAILWAY_|DATABASE_URL$|PORT$|NODE_ENV$|SESSION_SECRET$|DINAR_MIGRATION_|DINAR_DEPLOYMENT_ENV$|DINAR_ACCEPTANCE_SYNTHETIC_|DINAR_SECRETS_SETUP_|WHOP_|DINAR_WHOP_|BDINAR_)/;
/** The only Whop names the owner may store: credentials, never the switches that turn payments on. */
const WHOP_CREDENTIALS = new Set(["WHOP_API_KEY", "WHOP_WEBHOOK_SECRET", "WHOP_COMPANY_ID"]);
for (const name of WRITABLE_FIELDS.keys()) {
  if (FORBIDDEN.test(name) && !WHOP_CREDENTIALS.has(name)) throw new Error(`catalog lists a forbidden variable: ${name}`);
}
for (const [name, { field }] of WRITABLE_FIELDS) {
  if (name.startsWith("VITE_") && field.kind === "secret") throw new Error(`a private credential may never be VITE_: ${name}`);
}

export type FieldCheck = { ok: boolean; error?: string; warning?: string };
export function checkFieldValue(field: FieldSpec, raw: string): FieldCheck {
  const value = raw.trim();
  if (!value) return { ok: false, error: "القيمة فارغة" };
  if (value.length > (field.format === "json-service-account" ? 20_000 : 4_000)) return { ok: false, error: "القيمة أطول من المسموح" };
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) return { ok: false, error: "القيمة تحتوي محارف تحكم" };
  if (field.format !== "json-service-account" && /\s/.test(value) && field.format !== "csv") return { ok: false, error: "القيمة تحتوي مسافات أو أسطرًا" };
  if (field.options && !field.options.includes(value)) return { ok: false, error: `القيم المقبولة: ${field.options.join("، ")}` };
  switch (field.format) {
    case "url": {
      try { const u = new URL(value); if (u.protocol !== "https:") return { ok: false, error: "يجب أن يبدأ الرابط بـ https://" }; } catch { return { ok: false, error: "رابط غير صالح" }; }
      break;
    }
    case "email": if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) return { ok: false, error: "بريد غير صالح" }; break;
    case "integer": if (!/^\d{1,7}$/.test(value)) return { ok: false, error: "رقم صحيح فقط" }; break;
    case "google-client-id": if (!/^[0-9A-Za-z-]+\.apps\.googleusercontent\.com$/.test(value)) return { ok: false, error: "يجب أن ينتهي بـ .apps.googleusercontent.com" }; break;
    case "twilio-sid": if (!/^[A-Z]{2}[0-9a-f]{32}$/.test(value)) return { ok: false, error: "صيغة SID: حرفان ثم 32 رمزًا ست عشريًا" }; break;
    case "json-service-account": {
      let parsed: unknown;
      try { parsed = JSON.parse(value); } catch { return { ok: false, error: "ليس JSON صالحًا" }; }
      const o = parsed as Record<string, unknown>;
      if (!o || o.type !== "service_account" || typeof o.project_id !== "string" || typeof o.private_key !== "string" || typeof o.client_email !== "string")
        return { ok: false, error: "يجب أن يكون ملف حساب خدمة (type, project_id, private_key, client_email)" };
      break;
    }
  }
  if (field.expectedPrefix && !value.startsWith(field.expectedPrefix))
    return { ok: true, warning: `المعتاد أن تبدأ القيمة بـ ${field.expectedPrefix}` };
  return { ok: true };
}
