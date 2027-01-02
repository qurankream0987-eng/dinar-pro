/**
 * Jassim Connect link flow (DINAR_CONNECT_LINK_FLOW): the owner's screens for linking a site, built
 * on the existing store link (Meta Tag / DNS ownership, #103), public preview (#105) and admin review.
 *
 *   1. «اربط نشاطك بجاسم»: what linking gives and «ابدأ الربط».
 *   2. «اكتمل الفحص»: the four scan steps with what this read really found (address, platform from
 *      the address and the page, link methods, products read), the permissions a site link has, and
 *      the owner's look at their own products; «موافق على الكل، تابع الربط» issues the ownership code.
 *   3. «حالة متجري في جاسم»: the real state of each part, and the Connect page for activation.
 *
 * Every figure comes from a stored record or the read that just happened; nothing is illustrative.
 * Pure builders; the turn in ai/connect-store-link-turn.ts reads the records.
 */
import { ComposedSurfaceSchema, type ComposedSurface } from "@workspace/api-zod/surface-composition";
import { connectStoreLinkEnabled } from "./partners";
import { connectEasyLinkEnabled, type PublicPreview } from "./public-catalog";

export function connectLinkFlowEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_LINK_FLOW?.trim().toLowerCase() === "true";
}

const money = (price: { amountMinor: number; currency: string; minorUnitScale: number } | null) =>
  price ? `${(price.amountMinor / 10 ** price.minorUnitScale).toFixed(price.minorUnitScale)} ${price.currency}` : "السعر غير ظاهر";
const AVAILABILITY: Record<string, string> = { AVAILABLE: "متوفر", UNAVAILABLE: "غير متوفر", UNKNOWN: "التوفر غير ظاهر" };
/** The platforms whose store pages Jassim reads; anything else is a website read the same way. */
const KNOWN = new Set(["SHOPIFY", "SALLA", "ZID", "WOOCOMMERCE", "MCP_NATIVE"]);

/** The whole «link in the chat» path is on: a link sent here is read, not only announced. */
export const linkFlowReady = (env: NodeJS.ProcessEnv = process.env) => connectLinkFlowEnabled(env) && connectStoreLinkEnabled(env);

export function linkIntroSurface(): ComposedSurface {
  return ComposedSurfaceSchema.parse({
    version: 1, label: "اربط نشاطك بجاسم", size: "MEDIUM", state: "READY", testId: "connect-intro",
    sections: [
      { type: "header", title: "اربط نشاطك بجاسم", subtitle: "جاسم كونيكت", badge: { label: "ربط موقع", tone: "INFO" } },
      { type: "text", text: "خلّ جاسم يتعرّف على منتجاتك وخدماتك، ويعرضها للعملاء، ويساعدهم في البحث والطلب مباشرة من المحادثة." },
      { type: "linkInput", label: "رابط موقعك أو متجرك", placeholder: "https://mystore.com", submitLabel: "اربط", messagePrefix: "اربط متجري", testId: "connect-intro-link" },
      { type: "facts", rows: [
        { label: "البحث في منتجاتك وخدماتك", value: "بعد قراءة صفحتك العامة" },
        { label: "استقبال طلبات الشراء", value: "بعد توثيق الموقع واعتماد جاسم" },
        { label: "المواعيد والحجوزات والتوصيل", value: "حسب أدوات منصتك المربوطة" },
      ] },
      { type: "notice", tone: "INFO", text: "بعد الرابط يتعرّف جاسم على منصتك ويعرض خطوة التحقق المناسبة، دون أن تحتاج لفهم API أو MCP. الدفع يبقى في متجرك؛ جاسم لا يمسك المال. لم يُنشأ شيء بعد." },
      { type: "actions", items: [
        connectEasyLinkEnabled()
          ? { kind: "SEND", label: "عندي رابط API ومفتاح", message: "اربط متجري بمفتاح", emphasis: "QUIET" }
          : { kind: "SEND", label: "الربط بمفتاح API", message: "أريد مفتاح API", emphasis: "QUIET" },
      ] },
    ],
  });
}

/** A company that serves others (delivery, transport): what registering gives, and its first step here in the chat. */
export function serviceIntroSurface(inChat = linkFlowReady()): ComposedSurface {
  return ComposedSurfaceSchema.parse({
    version: 1, label: "اربط شركتك بجاسم", size: "MEDIUM", state: "READY", testId: "connect-service-intro",
    sections: [
      { type: "header", title: "اربط شركتك بجاسم", subtitle: "جاسم كونيكت", badge: { label: "خدمات", tone: "INFO" } },
      { type: "text", text: "بعد الربط يقترح جاسم شركتك في بطاقة الطلب، فيرى الزبون الأجرة والمدة ويرسل طلبه إلى نظامك ويتابعه من المحادثة." },
      ...(inChat ? [{ type: "linkInput", label: "رابط موقع شركتك", placeholder: "https://mycompany.com", submitLabel: "اربط", messagePrefix: "اربط متجري", testId: "connect-service-link" }] : []),
      { type: "facts", rows: [
        { label: "1. نشاطك", value: "سجّله وأثبت ملكية موقعك" },
        { label: "2. خدماتك", value: "اكتب «خدمات شركتي» لتربط نظامك، أو استقبل الطلبات برابط بلا نظام" },
        { label: "3. موافقتك", value: "تختار أنت كل خدمة تفتحها للزبائن" },
      ] },
      { type: "notice", tone: "INFO", text: "لا يصل طلب إلى شركتك إلا بعد تأكيد الزبون. لم يُنشأ شيء بعد." },
      { type: "actions", items: [
        ...(inChat ? [] : [{ kind: "NAVIGATE", label: "وثّق موقعك في كونكت", path: "/connect", emphasis: "PRIMARY" }]),
        { kind: "SEND", label: "شركة توصيل بلا موقع", message: "سجّل شركة توصيل", emphasis: "QUIET" },
      ] },
    ],
  });
}

export type ScanInput = {
  hostname: string;
  /** From the address alone (connect-store-link-turn platformOf). */
  platform: string;
  platformLabel: string;
  oauthLabel?: string;
  preview?: PublicPreview;
  hasBusiness: boolean;
  /** DINAR_CONNECT_LINK_INLINE_BUSINESS: register the business in the chat instead of sending the owner to /connect. */
  inlineBusiness?: boolean;
};

/** The real scan: what this one read found, step by step, then permissions and the owner's look. */
export function linkScanSurface(input: ScanInput): ComposedSurface {
  const read = input.preview && input.preview.status !== "UNREADABLE" ? input.preview : undefined;
  const scan = read?.scan;
  const platform = scan?.platform ?? (input.platform !== "GENERIC_STORE" ? input.platform : undefined);
  const platformLabel = scan?.platformLabel ?? (platform ? input.platformLabel : "موقع ويب");
  const known = Boolean(platform && KNOWN.has(platform));
  const methods = [
    "رمز Meta Tag في صفحتك الرئيسية (الأسهل)",
    "سجل DNS في إعدادات نطاقك",
    ...(input.oauthLabel ? [`تفويض ${input.oauthLabel} الرسمي: غير مفعّل بعد`] : []),
    ...(scan?.mcpAdvertised ? ["الموقع يعلن واجهة MCP: تُربط بعد التوثيق"] : []),
    ...(scan?.ucp ? [`UCP ${scan.ucp.version}${scan.ucp.permalink ? ": رابط دفع المتجر جاهز" : ""}${scan.ucp.transports.length ? ` (${scan.ucp.transports.join("/")})` : ""}`] : []),
    ...(scan?.ucp?.catalogRead ? ["المنتجات قُرئت من كتالوج UCP الخاص بالمتجر (أسعار ومعرّفات دقيقة)"] : []),
  ];
  const sections: unknown[] = [
    { type: "header", title: "اكتمل الفحص", subtitle: input.hostname, badge: scan?.ucp ? { label: "يدعم UCP", tone: "SUCCESS" } : known ? { label: "مدعومة", tone: "SUCCESS" } : { label: "موقع ويب", tone: "INFO" } },
    { type: "timeline", label: "خطوات الفحص", steps: [
      { label: "فحص رابط الموقع", state: "DONE", detail: `${input.hostname} عنوان عام بـ https` },
      { label: "التعرّف على منصة المتجر", state: "DONE", detail: known ? platformLabel : "لم تُعرف منصة محددة؛ يُقرأ كموقع ويب عام" },
      { label: "اكتشاف طرق الربط المتاحة", state: "DONE", detail: methods.join("، ").slice(0, 240) },
      read
        ? { label: "تحديد المنتجات والخدمات", state: "DONE", detail: `قرأت ${read.itemCount} من صفحتك العامة${scan?.services ? `، منها ${scan.services} خدمة` : ""}` }
        : { label: "تحديد المنتجات والخدمات", state: "CANCELLED", detail: input.preview?.status === "UNREADABLE" ? input.preview.reason.slice(0, 240) : "لم تُقرأ الصفحة في هذا الفحص" },
    ] },
  ];
  if (read) {
    sections.push(
      { type: "metrics", label: "ملخص البيانات المكتشفة", items: [
        { key: "items", label: "المنتجات والخدمات", value: String(read.itemCount) },
        { key: "priced", label: "بسعر ظاهر", value: String(scan?.priced ?? read.items.filter((item) => item.price).length) },
        { key: "stock", label: "بتوفر ظاهر", value: String(scan?.availabilityKnown ?? 0) },
      ] },
      { type: "options", label: "هكذا يراها عملاؤك", items: read.items.slice(0, 4).map((item, index) => ({
        key: `item-${index + 1}`, title: item.title.slice(0, 120), subtitle: money(item.price),
        badge: { label: AVAILABILITY[item.availability ?? "UNKNOWN"] ?? "التوفر غير ظاهر", tone: item.availability === "AVAILABLE" ? "SUCCESS" : "NEUTRAL" },
      })) },
    );
  }
  sections.push(
    { type: "facts", rows: [
      { label: "المنتجات والكتالوج", value: "قراءة فقط من صفحتك العامة" },
      { label: "الطلبات والشراء", value: "في متجرك؛ وداخل جاسم بعد التوثيق واعتماد جاسم وموافقتك" },
    ] },
    { type: "notice", tone: "INFO", text: "لا يعدّل جاسم متجرك ولا يمسك أموالك. المعاينة لا تنشئ طلبات ولا تغيّر شيئًا، ولا تظهر منتجاتك للمشترين قبل مراجعة جاسم." },
    ...(!input.hasBusiness && input.inlineBusiness ? [{ type: "notice", tone: "INFO", text: `بمتابعتك أسجّل نشاطك مجانًا كمسودة باسم «${input.hostname}»، بلا مستندات، وتغيّر الاسم متى شئت.` }] : []),
    { type: "actions", items: [
      input.hasBusiness
        ? { kind: "SEND", label: "موافق على الكل، تابع الربط", message: `تابع ربط ${input.hostname}`, emphasis: "PRIMARY", testId: "connect-scan-continue" }
        : input.inlineBusiness
          ? { kind: "SEND", label: "سجّل نشاطي التجاري وتابع الربط", message: `تابع ربط ${input.hostname}`, emphasis: "PRIMARY", testId: "connect-scan-register-business" }
          : { kind: "NAVIGATE", label: "أضف نشاطك في جاسم كونكت", path: "/connect", emphasis: "PRIMARY" },
      ...(read ? [{ kind: "SEND", label: "هناك بيانات تحتاج مراجعة", message: `بيانات ${input.hostname} تحتاج مراجعة`, emphasis: "QUIET" }] : []),
    ] },
  );
  return ComposedSurfaceSchema.parse({ version: 1, label: "فحص الموقع", size: "WIDE", state: "READY", testId: "connect-scan", sections });
}

/** DINAR_CONNECT_EASY_LINK: the answer to a pasted link. What buyers see now, and one next step. */
export function easyLinkSurface(input: ScanInput): ComposedSurface {
  const read = input.preview && input.preview.status !== "UNREADABLE" ? input.preview : undefined;
  const platformLabel = read?.scan?.platformLabel ?? (input.platform !== "GENERIC_STORE" ? input.platformLabel : "متجر بموقع خاص");
  const next = { kind: "SEND", label: "استقبل الطلبات داخل جاسم", message: `تابع ربط ${input.hostname}`, emphasis: "PRIMARY", testId: "connect-easy-orders" };
  return ComposedSurfaceSchema.parse({
    version: 1, label: "ربط المتجر", size: "MEDIUM", state: "READY", testId: "connect-easy",
    sections: [
      { type: "header", title: read?.live ? "منتجاتك ظاهرة الآن في جاسم" : read ? "قرأت منتجاتك" : "لم أستطع قراءة منتجاتك", subtitle: input.hostname, badge: read?.live ? { label: "غير موثّق", tone: "WARNING" } : { label: read ? "غير ظاهر" : "لم تُقرأ", tone: "NEUTRAL" } },
      { type: "facts", rows: [
        { label: "نوع المتجر", value: platformLabel },
        ...(read ? [{ label: "المنتجات", value: String(read.itemCount) }] : []),
        ...(read?.live ? [{ label: "الشراء", value: "يفتح صفحة المنتج في موقعك" }] : []),
      ] },
      ...(read ? [{ type: "options", label: "هكذا يراها المشتري", items: read.items.slice(0, 4).map((item, index) => ({
        key: `item-${index + 1}`, title: item.title.slice(0, 120), subtitle: money(item.price),
        badge: { label: AVAILABILITY[item.availability ?? "UNKNOWN"] ?? "التوفر غير ظاهر", tone: item.availability === "AVAILABLE" ? "SUCCESS" : "NEUTRAL" },
      })) }] : []),
      { type: "notice", tone: "INFO", text: "لاستقبال الطلبات داخل جاسم أو تحديث المخزون نثبت أولًا أن المتجر لك. جاسم لا يعدّل متجرك ولا يمسك المال." },
      ...(!input.hasBusiness && input.inlineBusiness ? [{ type: "notice", tone: "INFO", text: `إذا تابعت أسجّل نشاطك مجانًا باسم «${input.hostname}»، بلا مستندات.` }] : []),
      { type: "actions", items: [
        input.hasBusiness || input.inlineBusiness ? next : { kind: "NAVIGATE", label: "أضف نشاطك في جاسم كونكت", path: "/connect", emphasis: "PRIMARY" },
        ...(read?.live ? [{ kind: "SEND", label: "أوقف ظهور منتجاتي", message: `أخفِ متجري ${input.hostname}`, emphasis: "QUIET", testId: "connect-easy-hide" }] : []),
      ] },
    ],
  });
}

export type ActivationInput = {
  hostname?: string;
  siteVerified: boolean;
  catalogStatus?: string;
  catalogItems?: number;
  /** Shown to buyers now, reviewed or not (DINAR_CONNECT_EASY_LINK). */
  catalogLive?: boolean;
  partnerStatus?: string;
  /** The business registered in the chat, when there is one. */
  business?: { name: string; status: string };
  inJassimOrders: boolean;
};

const CATALOG_STATUS: Record<string, string> = {
  PENDING_REVIEW: "بانتظار مراجعة جاسم", LISTED: "ظاهرة للمشترين", REJECTED: "لم تُقبل للعرض", HIDDEN: "مخفية بقرار من جاسم",
};
const PARTNER_STATUS: Record<string, string> = {
  APPROVED: "معتمد", PENDING_REVIEW: "بانتظار الاعتماد", DRAFT: "لم يُقدَّم للاعتماد", DOCUMENTS_REQUIRED: "ينقصه مستندات", SUSPENDED: "موقوف", REJECTED: "مرفوض",
};

const BUSINESS_STATUS: Record<string, string> = { DRAFT: "محفوظ كمسودة", ACTIVE: "مسجّل ونشط", SUSPENDED: "موقوف", CLOSED: "مغلق" };
export const businessStatusLine = (business: { name: string; status: string }) =>
  `نشاطك «${business.name.slice(0, 60)}» ${BUSINESS_STATUS[business.status] ?? business.status} في جاسم.`;

/** «حالة متجري في جاسم»: each part's real state; activation is the owner's own step on the Connect page. */
export function linkActivationSurface(input: ActivationInput): ComposedSurface {
  const approved = input.partnerStatus === "APPROVED";
  const ready = input.siteVerified && approved;
  const rows = [
    ...(input.business ? [["business", "النشاط في جاسم", `${input.business.name.slice(0, 60)}: ${BUSINESS_STATUS[input.business.status] ?? input.business.status}`]] : []),
    ["link", "ربط الموقع", input.hostname ? (input.siteVerified ? `${input.hostname}: الملكية موثّقة` : `${input.hostname}: لم تُوثَّق الملكية بعد`) : "لا يوجد موقع مربوط"],
    ["catalog", "قراءة المنتجات", input.catalogStatus ? `${input.catalogItems ?? 0} — ${input.catalogLive && input.catalogStatus === "PENDING_REVIEW" ? "ظاهرة للمشترين كمتجر غير موثّق" : CATALOG_STATUS[input.catalogStatus] ?? input.catalogStatus}` : "لم تُقرأ بعد"],
    ["search", "البحث والاختيار", input.catalogLive || input.catalogStatus === "LISTED" || approved ? "متاح للمشترين" : "بعد مراجعة جاسم"],
    ["orders", "إنشاء الطلبات داخل جاسم", input.inJassimOrders && ready ? "متاح" : "بعد التوثيق واعتماد الشريك"],
    ["delivery", "التوصيل والحجوزات", "حسب أدوات منصتك المربوطة"],
    ["payment", "الدفع", input.inJassimOrders && ready ? "في متجرك، والدفع عند الاستلام وCliQ لدى نشاطك" : "في متجرك"],
    ["partner", "اعتماد النشاط", input.partnerStatus ? PARTNER_STATUS[input.partnerStatus] ?? input.partnerStatus : "لا يوجد نشاط في جاسم كونكت"],
  ];
  return ComposedSurfaceSchema.parse({
    version: 1, label: "حالة متجري في جاسم", size: "WIDE", state: "READY", testId: "connect-activation",
    sections: [
      { type: "header", title: ready ? "متجرك جاهز مع جاسم" : "حالة متجرك في جاسم", subtitle: input.hostname, badge: ready ? { label: "جاهز", tone: "SUCCESS" } : { label: "قيد الإعداد", tone: "WARNING" } },
      { type: "table", label: "ملخص إعدادات متجرك", columns: [{ key: "part", label: "الإعداد" }, { key: "state", label: "الحالة" }],
        rows: rows.map(([key, label, state]) => ({ key: key!, cells: [{ display: label! }, { display: state!.slice(0, 120) }] })) },
      { type: "notice", tone: "INFO", text: "تبقى إدارة المنتجات والأسعار والطلبات في نظام متجرك. هذه الحالة من سجلات جاسم الآن؛ لا يتغيّر شيء من هذه البطاقة." },
      { type: "actions", items: [
        ...(input.hostname && !input.siteVerified ? [{ kind: "SEND", label: "تابع الربط", message: `تابع ربط ${input.hostname}`, emphasis: "PRIMARY", testId: "connect-activation-continue" }] : []),
        { kind: "NAVIGATE", label: approved ? "إدارة نشاطي في جاسم كونكت" : "اعتماد تفعيل المتجر", path: "/connect", emphasis: input.hostname && !input.siteVerified ? "QUIET" : "PRIMARY", testId: "connect-activation-open" },
        { kind: "SEND", label: "مراجعة الإعدادات أولًا", message: "ملف قدرات نشاطي", emphasis: "QUIET" },
      ] },
    ],
  });
}
