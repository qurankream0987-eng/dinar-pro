import { useState } from "react";
import { Moon, Smartphone, Monitor, Sun } from "lucide-react";
import { ProductCard } from "./ProductCard";
import { OfferResultCard } from "./OfferResultCard";
import { AdCard } from "./AdCard";
import { DealCard, type DealCardData } from "./DealCard";
import { PlanCard, type PlanRecommendation } from "./PlanCard";
import { UpgradeCard, type UpgradeOverviewData } from "./UpgradeCard";
import "./tokens.css";

/* 100% synthetic sample data — zero real user or server data. */
const SAMPLE_OFFER = {
  id: "sample-offer-001",
  title: "تويوتا كامري GLE 2022 — نظيفة جدًا صيانة الوكالة",
  category: "سيارات",
  unitPrice: "14,800",
  currency: "JOD",
  city: "عمّان",
  area: "عبدون",
  isSponsored: true,
  visualMatch: "EXACT" as const,
  rating: 4.8,
  reviewCount: 19,
  inventoryMode: "LIMITED",
  availableQuantity: 1,
  recommendationReasons: ["مطابق لميزانيتك وموقعك في عمّان", "سعر أقل من متوسط الفئة"],
  attributes: { mileage: 42000, transmission: "أوتوماتيك" },
  offerSummary: {
    classification: "VERIFIED_DISCOUNT",
    referencePriceVerified: true,
    verifiedDiscountPercent: 8,
    verifiedReferencePrice: "16,100 JOD",
  },
};

const SAMPLE_DEAL: DealCardData = {
  kind: "DEAL_CARD",
  orderId: "sample-ord-102",
  orderReference: "DN-4029",
  viewerRole: "BUYER",
  status: "AWAITING_PAYMENT",
  statusLabel: "بانتظار الاتفاق على الدفع",
  countryName: "الأردن",
  currency: "JOD",
  title: "لابتوب Apple MacBook Air M3 — 256GB",
  imageUrl: null,
  sellerName: "متجر التقنية الحديثة (نموذج)",
  buyerName: "مشتري تجريبي",
  items: [{ title: "MacBook Air M3", quantity: 1, unitPrice: "680.00", total: "680.00" }],
  quantity: 1,
  subtotal: "680.00",
  total: "680.00",
  delivery: { method: "PICKUP", status: "PENDING" },
  acceptedMethods: [
    { code: "CLIQ", label: "كليك (CliQ)", kind: "DIRECT", available: true },
    { code: "COD", label: "الدفع عند الاستلام", kind: "COD", available: true },
    { code: "BANK", label: "تحويل بنكي", kind: "DIRECT", available: true },
  ],
  proposal: { code: "CLIQ", label: "كليك (CliQ)", by: "SELLER", awaiting: "BUYER" },
  agreedMethod: null,
  approvals: { seller: true, buyer: false },
  instructions: null,
  instructionsState: "NOT_SHARED_YET",
  cod: null,
  payment: { verification: "NONE", platformVerified: false },
  actions: ["ACCEPT_PROPOSAL", "REJECT_PROPOSAL", "APPROVE_TERMS"],
  terms: {
    current: {
      version: 2,
      status: "PROPOSED",
      statusLabel: "بانتظار موافقتك",
      lines: [
        { key: "price", label: "السعر الإجمالي", value: "680.00 JOD" },
        { key: "delivery", label: "الاستلام", value: "استلام شخصي — خلدا" },
        { key: "payment", label: "وسيلة الدفع", value: "كليك (CliQ)" },
        { key: "warranty", label: "الضمان", value: "فحص قبل الاستلام" },
      ],
      proposedBy: "SELLER",
      approvals: { buyer: false, seller: true },
      awaiting: ["BUYER"],
      outdated: false,
      agreedAt: null,
    },
    previousVersion: 1,
    changes: [{ key: "price", label: "السعر", before: "710.00 JOD", after: "680.00 JOD" }],
    actions: ["APPROVE_TERMS"],
    hint: null,
    notice: "سجل اتفاق بين الطرفين فقط؛ لا يتحقق النظام من التحويلات الخارجية.",
  },
  commission: null,
  notice: "الدفع يتم مباشرة بين الطرفين أو عند الاستلام. لا تدخل كلمات مرور أو رموز تحقق في المحادثة.",
};

const SAMPLE_PLAN: PlanRecommendation = {
  trigger: "LISTING_LIMIT_REACHED",
  targetTier: "MERCHANT_PRO",
  title: "باقة التاجر المحترف",
  reason: "اقتربت من الحد الشهري للإعلانات النشطة في الباقة المجانية.",
  feature: "مناسبة لمتاجر تبيع يوميًا وتحتاج أولوية في الظهور وأدوات إدارة متقدمة.",
  limits: [
    { label: "الإعلانات النشطة", value: "50 إعلان" },
    { label: "رسائل الذكاء اليومية", value: "300 رسالة" },
    { label: "الترويج الذكي", value: "مدمج" },
  ],
  limitsNote: "الأرقام توضيحية لأغراض المعاينة فقط.",
  priceLabel: "19 JOD / شهريًا",
  action: { kind: "SEND", label: "اعرض الباقات", message: "اعرض الباقات" },
  dismiss: { label: "ليس الآن", trigger: "LISTING_LIMIT_REACHED" },
  note: "لا يتم أي خصم تلقائي؛ يمكنك الإلغاء أو التعديل في أي وقت.",
};

const SAMPLE_UPGRADE: UpgradeOverviewData = {
  currentPlanLabel: "الباقة الأساسية",
  renewsAtLabel: "1 يناير 2027",
  resources: [
    { resource: "LISTINGS", label: "الإعلانات المنشورة", used: 9, limit: 10, remaining: 1, included: true },
    { resource: "MESSAGES", label: "رسائل جاسم الذكي", used: 120, limit: 200, remaining: 80, included: true },
  ],
  tokens: { used: 42_500, limit: 100_000, remaining: 57_500 },
  premiumTrial: {
    eligible: true,
    enabled: true,
    status: "AVAILABLE",
    used: 1,
    limit: 3,
    remaining: 2,
  },
  billingNote: "بيانات استخدام تجريبية للمعاينة فقط — بدون اتصال بأي خادم.",
};

export function CardsV2Preview() {
  const [dark, setDark] = useState(false);
  const [mobileFrame, setMobileFrame] = useState(true);
  const [lastAction, setLastAction] = useState<string>("اضغط على أي زر داخل البطاقات لتجربة التفاعل.");

  const log = (msg: string) => setLastAction(msg);

  return (
    <main
      dir="rtl"
      lang="ar"
      data-theme={dark ? "dark" : "light"}
      className={dark ? "dark min-h-screen w-full transition-colors" : "min-h-screen w-full transition-colors"}
      style={{ background: "var(--v2-canvas-bg)", color: "var(--v2-text-primary)" }}
    >
      <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        {/* Toolbar */}
        <header className="v2-glass-card mb-6 flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <h1 className="text-lg font-extrabold">مختبر بطاقات جاسم v2 — زجاج ثلاثي الأبعاد</h1>
            <p className="mt-0.5 text-xs" style={{ color: "var(--v2-text-muted)" }}>
              بيانات تجريبية بالكامل · دعم Light/Dark · RTL · 375px Mobile-First · احترام prefers-reduced-motion
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileFrame((v) => !v)}
              className="v2-glass-tap inline-flex items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold"
              style={{ borderColor: "var(--v2-glass-border)", background: "var(--v2-glass-bg-subtle)" }}
            >
              {mobileFrame ? <Monitor size={15} aria-hidden="true" /> : <Smartphone size={15} aria-hidden="true" />}
              <span>{mobileFrame ? "عرض سطح المكتب" : "عرض جوال 375px"}</span>
            </button>
            <button
              type="button"
              onClick={() => setDark((v) => !v)}
              className="v2-glass-tap inline-flex items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold"
              style={{ borderColor: "var(--v2-glass-border)", background: "var(--v2-glass-bg-subtle)" }}
            >
              {dark ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />}
              <span>{dark ? "وضع فاتح" : "وضع داكن"}</span>
            </button>
          </div>
        </header>

        {/* Action feedback bar */}
        <div
          role="status"
          aria-live="polite"
          className="v2-glass-inset mb-6 px-4 py-2.5 text-xs font-medium"
          style={{ color: "var(--v2-text-secondary)" }}
        >
          آخر تفاعل: <strong style={{ color: "var(--v2-text-primary)" }}>{lastAction}</strong>
        </div>

        {/* Cards stage */}
        <div
          className={
            mobileFrame
              ? "mx-auto flex w-full max-w-[375px] flex-col gap-6"
              : "grid grid-cols-1 items-start gap-6 md:grid-cols-2"
          }
        >
          <div className="space-y-2">
            <h2 className="text-xs font-bold" style={{ color: "var(--v2-text-muted)" }}>1. بطاقة منتج (ProductCard)</h2>
            <ProductCard
              title="سماعة Apple AirPods Pro (الجيل الثاني)"
              priceLabel="165 JOD"
              available
              sellerName="متجر الصوتيات الذكية"
              city="عمّان"
              attributes={[
                { label: "الحالة", value: "جديد بالكرتون" },
                { label: "الضمان", value: "سنة كاملة" },
              ]}
              actionLabel="أضف إلى السلة"
              onAction={() => log("ProductCard → أضف إلى السلة")}
            />
          </div>

          <div className="space-y-2">
            <h2 className="text-xs font-bold" style={{ color: "var(--v2-text-muted)" }}>2. بطاقة نتيجة بحث (OfferResultCard)</h2>
            <OfferResultCard
              offer={SAMPLE_OFFER}
              conversational
              onOpen={() => log(`OfferResultCard → فتح الإعلان ${SAMPLE_OFFER.id}`)}
            />
          </div>

          <div className="space-y-2">
            <h2 className="text-xs font-bold" style={{ color: "var(--v2-text-muted)" }}>3. بطاقة إعلان ذكي (AdCard)</h2>
            <AdCard
              merchantName="معرض النخبة للسيارات (نموذج)"
              budgetLabel="25 JOD"
              durationLabel="7 أيام"
              adHeadline="تويوتا كامري 2022 بأقل من سعر السوق"
              adBody="فحص كامل، صيانة وكالة، ومتاحة للمعاينة الفورية في عمّان."
              opportunities={[
                {
                  listingId: "opp-1",
                  title: "تويوتا كامري GLE 2022",
                  placementLabel: "إعلان مميز",
                  rationaleAr: "طلب مرتفع في عمّان هذا الأسبوع ضمن فئة السيدان.",
                  demandBadge: "طلب مرتفع +34%",
                },
                {
                  listingId: "opp-2",
                  title: "هونداي توسان 2021",
                  placementLabel: "بحث ممول",
                  rationaleAr: "فرصة ظهور قوية أمام الباحثين عن دفع رباعي اقتصادي.",
                },
              ]}
              analytics={{ impressions: 1420, clicks: 89, ctrLabel: "6.3%", attributedOrders: 3 }}
              onApproveMandate={() => log("AdCard → اعتماد المسودة والمتابعة لتأكيد الدفع")}
            />
          </div>

          <div className="space-y-2">
            <h2 className="text-xs font-bold" style={{ color: "var(--v2-text-muted)" }}>4. بطاقة صفقة واتفاق (DealCard)</h2>
            <DealCard
              card={SAMPLE_DEAL}
              active
              onSend={(msg) => log(`DealCard → إرسال: "${msg}"`)}
            />
          </div>

          <div className="space-y-2">
            <h2 className="text-xs font-bold" style={{ color: "var(--v2-text-muted)" }}>5. بطاقة اقتراح باقة (PlanCard)</h2>
            <PlanCard
              card={SAMPLE_PLAN}
              active
              onSend={(msg) => log(`PlanCard → إرسال: "${msg}"`)}
              onDismiss={(trigger) => log(`PlanCard → تم تجاهل الاقتراح (${trigger})`)}
            />
          </div>

          <div className="space-y-2">
            <h2 className="text-xs font-bold" style={{ color: "var(--v2-text-muted)" }}>6. بطاقة الترقية والاستخدام (UpgradeCard)</h2>
            <UpgradeCard
              overview={SAMPLE_UPGRADE}
              onUsePremiumTrial={() => log("UpgradeCard → استخدام رسالة تجريبية مميزة")}
              onUpgrade={() => log("UpgradeCard → عرض الباقات والترقية")}
              onOpenInChat={() => log("UpgradeCard → عرض التفاصيل في المحادثة")}
            />
          </div>
        </div>
      </div>
    </main>
  );
}

export default CardsV2Preview;
