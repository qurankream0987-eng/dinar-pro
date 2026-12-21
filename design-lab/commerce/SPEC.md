# Commerce v2 — Specification (Unified Chat Cards)

Everything lives inside **Jassim's ONE unified chat** as interactive 3D glass cards and quick-tap buttons (44px+ minimum tap targets, Arabic RTL first, Light/Dark, `prefers-reduced-motion` safe).

Code: [`src/v2-lab/commerce/`](file:///home/antigravity/qurankream0987-eng/dinar-pro/src/v2-lab/commerce/index.ts) • Cards: [`src/v2-lab/commerce/cards/`](file:///home/antigravity/qurankream0987-eng/dinar-pro/src/v2-lab/commerce/cards/index.ts) • Evals: [`evals/commerce/runner.ts`](file:///home/antigravity/qurankream0987-eng/dinar-pro/evals/commerce/runner.ts)

---

## 1. Unified Multi-Seller Cart (`cart.ts` / `LiveCartCard.tsx`)
- **Triggers:** Speech (`«أضف هذا للسلة»`, `«ضيف الثاني للعربة»`, `«حط الأول بالسلة»`) or the card's `+ أضف للسلة` button.
- **Structure:** Single cart across sellers, grouped by `sellerId`. Live totals per seller and per currency.
- **Persistence:** Saved for `REGISTERED` users (no expiry). `GUEST` carts expire after **24 hours** (`86,400,000 ms`); promoted cleanly when a guest signs in.
- **Checkout:** Opens **one deal thread per seller** using the existing agreement card with **Cash on Delivery (`الدفع عند الاستلام`)**.
- **Exact Arabic Card Texts:**
  - Title: `سلة المشتريات`
  - Subtitle: `{totalItems} منتج • {sellerCount} بائع • محفوظة 24 ساعة` (guests) / `محفوظة بحسابك` (registered)
  - Empty state: `سلتك فارغة الآن. قل: «أضف هذا للسلة» أو اضغط زر السلة في أي منتج.`
  - Checkout CTA: `إتمام الطلب • الدفع عند الاستلام ({sellerCount} صفقة/صفقات)`
  - Agreement Card Title: `اتفاق شراء مع {sellerName}` • Payment label: `الدفع عند الاستلام`

---

## 2. Seller Orders Summary Card (`seller-orders.ts` / `SellerOrdersCard.tsx`)
- **Trigger:** Speech `«جاسم ما الطلبات التي وصلتني؟»` (and variants).
- **Statuses & Labels:**
  - `NEW` → `جديد`
  - `AWAITING_REPLY` → `بانتظار رد`
  - `AGREED` → `تم الاتفاق`
  - `CLOSED` → `مغلق`
- **Displayed per order:** Product title, buyer name, time, amount/currency, status badge.
- **Quick buttons (44px+):** `رد` (`REPLY` → `AWAITING_REPLY`), `تأكيد` (`CONFIRM` → `AGREED`), `رفض` (`DECLINE` → `CLOSED`).
- **Speech follow-ups:** `«طلبات اليوم فقط»`, `«الجديدة فقط»`, `«اللي تنتظر ردي»`, `«المتفق عليها»`, `«المغلقة»`.
- **Empty state:** `لا توجد طلبات مطابقة حالياً. جرّب: «الطلبات الجديدة» أو «طلبات اليوم فقط».`

---

## 3. Promo Carousel (`promo-carousel.ts` / `PromoCarouselCard.tsx`)
- **Max slides:** `3` slides per promo card.
- **Rotation:** Every `6s` (`6000ms`).
- **Interaction:** Pause immediately on touch/pointer down; resume after `10s` (`10000ms`) idle.
- **Reduced Motion:** No auto-rotation when `prefers-reduced-motion: reduce`; navigation via dots + swipe only.
- **Impression counting:** Count an impression **only after** `>= 1s` (`1000ms`) continuously visible **AND** `>= 50%` intersection ratio on screen.
- **Frequency cap:** Same ad max **`3` impressions per UTC day per user**.
- **Badge:** `ممول` • Manual caption: `تحريك يدوي` • Auto caption: `يتجدد كل 6 ثوانٍ` • Paused caption: `متوقف مؤقتاً`.

---

## 4. Interest-Based Ads (`interest-ads.ts` / `InterestAdCard.tsx`)
- **General categories only:** `food`, `sports`, `electronics`, `fashion`, `home`, `automotive`, `beauty`, `travel`, `kids`, `books`.
- **Privacy invariant:** Store **only** `{ category, score, updatedAt, disabled }` — **NEVER** raw conversation text.
- **Example:** User says `«جائع»` → infers `food` → nearby restaurant ad with headline: `قد يعجبك هذا المطعم`.
- **Transparency & Control:**
  - Badge: `ممول`
  - Toggle button: `لماذا أرى هذا؟`
  - Single-sentence explanation: `ترى هذا الإعلان لأن اهتماماتك العامة تشمل «{categoryLabelAr}» ولا نحفظ نص محادثاتك.`
  - Opt-out button: `إيقاف إعلانات {categoryLabelAr}`
- **Hard Sensitive-Topic Ban (ZERO targeting, even if mentioned alongside benign words):**
  - `health`, `religion`, `politics`, `finances`, `legal`, `adult`, `personal_crisis` (handles Arabic definite prefixes `ال` / `لل` / `بال`).

---

## 5. Smart Complementary Suggestions (`smart-suggestions.ts` / `SmartSuggestionCard.tsx`)
- **Example:** `shampoo` → `towel`.
- **Ranking priority:** `CO_PURCHASE` (100) > `CO_VIEW` (60) > `COMPLEMENTARY_CATEGORY` (35). Paid items receive a small ranking boost (+5) and **must** display the `ممول` badge.
- **Strict cap:** **Maximum `1` suggestion per chat reply**.
- **Exact Arabic labels:**
  - Organic badge: `اقتراح مكمّل` • Paid badge: `ممول`
  - Reason (co-purchase): `كثيرون اشتروا هذا مع {baseTitleAr}`
  - Reason (co-view): `مكمل شائع يُشاهد مع {baseTitleAr}`
  - Reason (complementary): `يكمّل اختيارك من {baseTitleAr}`
  - CTA: `أضف للسلة`

---

## Verification Summary
- **Unit tests:** `9 / 9` passed (`npx tsx --test --experimental-test-coverage src/v2-lab/commerce/commerce.test.ts`).
  - Line coverage per engine file: `cart.ts` `98.56%`, `interest-ads.ts` `98.36%`, `promo-carousel.ts` `100%`, `seller-orders.ts` `100%`, `smart-suggestions.ts` `100%`, `normalize.ts` `100%`, `index.ts` `98.28%`. Branch coverage: `91.96%`, Function coverage: `90.17%`.
- **Arabic Evals (`evals/commerce/runner.ts`):**
  - Interest & sensitive-topic ban: **`32 / 32 (100.0%)`**
  - `"جائع"` → `"قد يعجبك هذا المطعم"` card contract: **`PASS`**
  - Smart suggestions: **`5 / 5 (100.0%)`**
