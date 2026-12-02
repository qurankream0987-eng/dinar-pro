# تقرير اختبار القبول — v0.3.0

كل ما يلي نُفِّذ فعلًا على هذا الجهاز (Bun 1.4.2، Windows، Git Bash).

## 1. الملخص

| الفحص | النتيجة |
|---|---|
| `bun test` | **133 pass / 0 fail**، 651 `expect`، 19 ملفًا، 14.96s |
| اختبارات التجارة وحدها | **48 pass / 0 fail**، 212 `expect`، 6 ملفات |
| `bun x tsc --noEmit` | 0 أخطاء (`strict` + `noUncheckedIndexedAccess`) |
| `bun run lint` | 0 مخالفة (7 قواعد) |
| `bun run secrets` | 0 نتيجة، 0 ملف env محلي |
| `bun run acceptance` | 6 أنماط مصنَّفة (4 REAL، 2 SIMULATED، 2 BLOCKED) |
| `bun run commerce` | 11 صفًا: 5 REAL، 3 SIMULATED، 1 DISABLED، 1 BLOCKED، 1 NOT TESTED |

لا يوجد بناء (لا bundler)؛ TypeScript يُفحص ولا يُجمَّع. لا أداة تغطية مثبتة، لذلك **لا نسبة تغطية مُدَّعاة**.

## 2. مخرجات حرفية

```
$ bun test
 133 pass
 0 fail
 651 expect() calls
Ran 133 tests across 19 files. [14.96s]
```

```
$ bun run commerce
STYLE                        | LABEL     | EVIDENCE
NATIVE STORE                 | REAL      | 1 منتج · شعار موثّق · 4 إجراءات مُقيَّدة بالقدرات
MULTI-MERCHANT CART          | REAL      | 2 سلات فرعية · عملتان · إجمالي موحّد غير محسوب (متعمَّد) · تكرار الطلب لم يُنفَّذ مرتين
CHECKOUT REVIEW              | REAL      | 1 سطر · إجمالي 349900 SAR · orderCreated=false · payment=DISABLED
MERCHANT HANDOFF             | REAL      | state=REQUIRES_MERCHANT_HANDOFF · host=shop-a.example · طلب مؤكَّد=true
MULTI-MERCHANT SEPARATION    | REAL      | 1 تاجر بلا صفحة دفع لم تُختلق له جلسة
SHOPIFY CONTRACT             | SIMULATED | تحويل أسعار Storefront إلى وحدات صغرى؛ لا اتصال حقيقي ولا checkoutUrl مُختلق
SALLA CONTRACT               | SIMULATED | قراءة كتالوج/طلبات فقط؛ لا قدرة دفع مُدَّعاة
UCP CONTRACT                 | SIMULATED | الدفع يُفعَّل فقط إذا أعلن الملف قدرة checkout
PAYMENT EXECUTION            | DISABLED  | أي حقل بطاقة يُرفض بـPAYMENT_DISABLED قبل التخزين
REAL SHOPIFY/SALLA MERCHANT  | BLOCKED   | لا بيانات اعتماد تاجر حقيقي
VISUAL CARD RENDERING        | NOT TESTED | العقد مُختبر؛ العرض المرئي مسؤولية Google
adapters: shopify=13 salla=7 ucp=9
cart items: 2 · sessions: 1 · orders: 1
```

## 3. تغطية الفئات المطلوبة

### A. الاكتشاف
`discovery.test.ts`, `mcp.test.ts`, `universal.test.ts`: MCP، OpenAPI، UCP، OAuth، خدمة مجهولة، endpoint غير صالح، بروتوكول غير مدعوم، قدرة غير متاحة.

### B. الصلاحيات
`security.test.ts`, `e2e.test.ts`, `hardening.test.ts`, `oauth-advanced.test.ts`, `commerce-catalog.test.ts`: منح الكل/الفرد/القراءة، سحب واحد/الكل، توكن منتهٍ، إبطال، تصعيد scope، مستأجر آخر.

### C. التجارة
`commerce-catalog.test.ts`, `commerce-product.test.ts`, `commerce-cart.test.ts`: متجر أصلي، API مستقل، عقود Salla/Shopify/UCP، تطبيع، شعار موثّق/بديل، متغيرات، تغيّر سعر، نفاد، بيانات قديمة.

### D. البطاقات
`commerce-cards.test.ts`: بيانات خادم، شعار صحيح، مصدر، إضافة للسلة، شراء، إجراء معطّل، إزالة/استعادة، منع التكرار، ثبات الحالة.

### E. السلة
`commerce-cart.test.ts`: تاجر واحد/متعدد، عملات، كميات، حذف، إعادة تحقق، فصل السلات.

### F. الدفع
`commerce-checkout.test.ts`: إنشاء، تعديل، مراجعة، مدخلات ناقصة، تسليم، رابط غير صالح، انتهاء، تكرار، فشل، تأكيد موثّق، فصل تجّار، دفع معطّل.

### G. الأمان
`commerce-security.test.ts`, `security.test.ts`, `hardening.test.ts`, `net.test.ts`: مصفوفة §2 في `SECURITY_REVIEW.md`.

## 4. ما لم يُنفَّذ

| البند | السبب |
|---|---|
| مزوّد Shopify/Salla/UCP حقيقي | لا اعتماد، `BLOCKED` |
| Chrome WebMCP | لا متصفح، `BLOCKED` |
| عرض بصري للبطاقة | مسؤولية Google، `NOT TESTED` |
| تتبّع شحن حقيقي | لا مزوّد |
| webhooks | غير منفّذة |
| قياس تغطية | لا أداة |

## 5. إعادة الإنتاج

```bash
cd artifacts/connect-universal
bun install
bun x tsc --noEmit
bun run lint
bun run secrets
bun test
bun run acceptance
bun run commerce
```

## 6. الحكم

الاختبارات ناجحة كما هو مذكور، والبنود غير المختبرة معلنة. لا ادعاء بأن أي مزوّد حقيقي يعمل.
