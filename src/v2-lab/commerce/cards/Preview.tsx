import { useState } from "react";
import "../../cards/tokens.css";
import {
  addToCart,
  applySellerOrderAction,
  checkoutCart,
  createCart,
  createInterestProfile,
  disableInterestCategory,
  getSmartSuggestion,
  matchInterestAd,
  recordInterestFromMessage,
  removeFromCart,
  summarizeSellerOrders,
  updateCartQuantity,
} from "../index.ts";
import type {
  CatalogProduct,
  CoActivityGraph,
  InterestAdCandidate,
  PromoSlide,
  SellerOrder,
} from "../types.ts";
import { InterestAdCard } from "./InterestAdCard.tsx";
import { LiveCartCard } from "./LiveCartCard.tsx";
import { PromoCarouselCard } from "./PromoCarouselCard.tsx";
import { SellerOrdersCard } from "./SellerOrdersCard.tsx";
import { SmartSuggestionCard } from "./SmartSuggestionCard.tsx";

const NOW = Date.UTC(2026, 11, 21, 10, 0, 0);

const SAMPLE_SLIDES: PromoSlide[] = [
  { adId: "ad-1", titleAr: "خصم 20% على العطور الأصلية", subtitleAr: "توصيل سريع داخل الكويت وعمان", ctaLabelAr: "تصفح العرض", sponsoredLabelAr: "ممول" },
  { adId: "ad-2", titleAr: "إلكترونيات بضمان سنة", subtitleAr: "سماعات وشواحن أصلية", ctaLabelAr: "اعرض المنتجات", sponsoredLabelAr: "ممول" },
  { adId: "ad-3", titleAr: "تجهيز متجرك خلال دقائق", subtitleAr: "ابدأ عرض منتجاتك في جاسم", ctaLabelAr: "ابدأ الآن", sponsoredLabelAr: "ممول" },
];

const SAMPLE_ADS: InterestAdCandidate[] = [
  { adId: "rest-1", category: "food", titleAr: "مطعم الديوانية للمشويات", ctaLabelAr: "اطلب الآن", isNearby: true, distanceKm: 1.4, city: "حولي", sponsored: true },
];

const SAMPLE_CATALOG: CatalogProduct[] = [
  { productId: "sh1", titleAr: "شامبو طبيعي بالأرغان", category: "shampoo", price: 4.5, currency: "KWD" },
  { productId: "tw1", titleAr: "منشفة قطنية فاخرة", category: "towel", price: 6.0, currency: "KWD", paid: true },
];

const SAMPLE_GRAPH: CoActivityGraph = {
  coPurchase: { sh1: ["tw1"] },
  coView: {},
  complementaryCategories: { shampoo: ["towel"] },
};

const INITIAL_ORDERS: SellerOrder[] = [
  { orderId: "o1", productId: "p1", productTitle: "قهوة عربية فاخرة 500غ", buyerId: "b1", buyerName: "أحمد العنزي", status: "NEW", amount: 12, currency: "KWD", createdAt: NOW - 15 * 60_000, updatedAt: NOW - 15 * 60_000 },
  { orderId: "o2", productId: "p2", productTitle: "مطحنة قهوة يدوية", buyerId: "b2", buyerName: "سارة محمد", status: "AWAITING_REPLY", amount: 18, currency: "KWD", createdAt: NOW - 2 * 3_600_000, updatedAt: NOW - 2 * 3_600_000 },
  { orderId: "o3", productId: "p3", productTitle: "دلة نحاس أصلية", buyerId: "b3", buyerName: "خالد العتيبي", status: "AGREED", amount: 24, currency: "KWD", createdAt: NOW - 5 * 3_600_000, updatedAt: NOW - 5 * 3_600_000 },
];

/**
 * Interactive Preview page for all 5 Commerce v2 glass cards.
 * Mobile-first (375px), Arabic RTL, Light/Dark toggle. Sample data only.
 */
export function CommerceV2Preview() {
  const [dark, setDark] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [cart, setCart] = useState(() => {
    let c = createCart("demo-user", "GUEST", NOW);
    c = addToCart(c, { productId: "sh1", sellerId: "s1", sellerName: "متجر العناية", title: "شامبو طبيعي", unitPrice: 4.5, currency: "KWD", quantity: 1 }, NOW);
    c = addToCart(c, { productId: "cf1", sellerId: "s2", sellerName: "محمصة الدار", title: "قهوة عربية", unitPrice: 8.0, currency: "KWD", quantity: 2 }, NOW);
    return c;
  });
  const [orders, setOrders] = useState<SellerOrder[]>(INITIAL_ORDERS);
  const [profile, setProfile] = useState(() => recordInterestFromMessage(createInterestProfile("demo-user"), "جائع", NOW));

  const interestMatch = matchInterestAd(profile, "جائع", SAMPLE_ADS);
  const suggestion = getSmartSuggestion(SAMPLE_CATALOG[0], SAMPLE_CATALOG, SAMPLE_GRAPH);
  const ordersSummary = summarizeSellerOrders(orders, { nowMs: NOW });

  return (
    <div
      dir="rtl"
      data-theme={dark ? "dark" : "light"}
      className={dark ? "dark min-h-screen p-4" : "min-h-screen p-4"}
      style={{ background: "var(--v2-canvas-bg)" }}
    >
      <div className="mx-auto max-w-[420px] space-y-5 pb-10">
        <header className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-[18px] font-bold" style={{ color: "var(--v2-text-primary)" }}>
              معاينة بطاقات التجارة v2
            </h1>
            <p className="text-[12px]" style={{ color: "var(--v2-text-muted)" }}>
              بيانات تجريبية • RTL • 375px+ • زجاج 3D
            </p>
          </div>
          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            className="v2-glass-tap min-h-[44px] rounded-full border px-4 text-[13px] font-semibold"
            style={{
              background: "var(--v2-glass-bg)",
              borderColor: "var(--v2-glass-border-strong)",
              color: "var(--v2-text-primary)",
            }}
          >
            {dark ? "الوضع الفاتح" : "الوضع الداكن"}
          </button>
        </header>

        {toast && (
          <div
            role="status"
            className="rounded-2xl border px-3 py-2 text-[13px] font-medium"
            style={{
              background: "var(--v2-tone-success-bg)",
              borderColor: "var(--v2-tone-success-border)",
              color: "var(--v2-tone-success-fg)",
            }}
          >
            {toast}
          </div>
        )}

        <LiveCartCard
          cart={cart}
          onUpdateQuantity={(id, qty) => setCart((c) => updateCartQuantity(c, id, qty, Date.now()))}
          onRemove={(id) => setCart((c) => removeFromCart(c, id, Date.now()))}
          onCheckout={() => {
            const res = checkoutCart(cart, Date.now());
            setCart(res.remainingCart);
            setToast(res.ok ? `تم فتح ${res.threads.length} صفقات (الدفع عند الاستلام)` : "السلة فارغة");
          }}
        />

        <SellerOrdersCard
          summary={ordersSummary}
          onAction={(orderId, action) => {
            setOrders((list) =>
              list.map((o) => (o.orderId === orderId ? applySellerOrderAction(o, action, Date.now()) : o)),
            );
            setToast(`تم تحديث الطلب (${action})`);
          }}
        />

        <PromoCarouselCard
          slides={SAMPLE_SLIDES}
          onSlideClick={(slide) => setToast(`فتح الإعلان: ${slide.titleAr}`)}
          onImpression={(adId) => setToast(`تم احتساب مشاهدة: ${adId}`)}
        />

        <InterestAdCard
          match={interestMatch}
          onCta={() => setToast("تم فتح المطعم")}
          onOptOutCategory={(cat) => {
            setProfile((p) => disableInterestCategory(p, cat, Date.now()));
            setToast("تم إيقاف إعلانات هذا الاهتمام");
          }}
        />

        {suggestion && (
          <SmartSuggestionCard
            suggestion={suggestion}
            onAddToCart={(p) => {
              setCart((c) =>
                addToCart(
                  c,
                  { productId: p.productId, sellerId: "s3", sellerName: "بيت القطن", title: p.titleAr, unitPrice: p.price, currency: p.currency, quantity: 1 },
                  Date.now(),
                ),
              );
              setToast(`تمت إضافة ${p.titleAr} إلى السلة`);
            }}
          />
        )}
      </div>
    </div>
  );
}
